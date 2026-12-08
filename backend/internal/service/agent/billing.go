package agent

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"
	"unicode/utf8"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"video-canvas/internal/llmgateway"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/logger"
	"video-canvas/internal/provider/modelcfg"
	"video-canvas/internal/rainmind"
	"video-canvas/internal/repository"
)

// maxCallErrorRunes 是调用记录里错误原因的最大字数，与列宽 255 对应。
const maxCallErrorRunes = 250

// AgentBillingRepo 是 Agent 对话计费所需的数据访问。
type AgentBillingRepo interface {
	// AvailableCredits 返回用户的可用积分（余额减冻结），没有账户返回 repository.ErrNotFound。
	AvailableCredits(ctx context.Context, userID uint64) (int, error)
	// CreateModelCall 创建一条待结算的调用记录。
	CreateModelCall(ctx context.Context, c *model.AgentModelCall) error
	// SettleModelCall 按实际用量结算一次调用：幂等，实扣额封顶在可用积分以内。
	SettleModelCall(ctx context.Context, in repository.SettleCallInput) (*model.AgentModelCall, error)
	// AddRunUsage 累加运行的步数和已花积分。
	AddRunUsage(ctx context.Context, id uint64, steps, credits int) error
	// GormDB 暴露底层 *gorm.DB，供外部计费意图绑定与结算的微事务使用（外部计费关闭时不调用）。
	GormDB() *gorm.DB
}

// AgentBilling 是 Agent 每次大模型调用的计费：调用前预检预算和余额，调用后按实际用量扣费。
//
// 不预先冻结，原因见 repository.SettleModelCall：调用结束后一次性扣，并发时可能略微透支，
// 所以实扣额封顶在可用积分以内，差额记在调用上；预检把绝大多数「钱不够」的情况挡在调用之前。
//
// 外部计费（RainMind M2-B step 3）：Begin 时事务外扣款（保守估计），微事务内 BindInTx；
// Settle 时按实际用量 SettleInTx（跳过本地 chargeCredits），差额 Outbox 退回。
type AgentBilling struct {
	repo             AgentBillingRepo
	externalBilling  *rainmind.BillingService
	externalOutbox   *rainmind.Outbox
	getExternalUser  func(ctx context.Context, userID uint64) (string, error)
}

// NewAgentBilling 创建计费服务；仅注入外部计费依赖时启用外部路径。
func NewAgentBilling(repo AgentBillingRepo, opts ...AgentBillingOption) *AgentBilling {
	b := &AgentBilling{repo: repo}
	for _, o := range opts {
		o(b)
	}
	return b
}

// AgentBillingOption 用于注入外部计费依赖。
type AgentBillingOption func(*AgentBilling)

// WithExternalBilling 注入 RainMind 外部计费；三项全非 nil 时启用。
func WithExternalBilling(billing *rainmind.BillingService, outbox *rainmind.Outbox, lookup func(ctx context.Context, userID uint64) (string, error)) AgentBillingOption {
	return func(b *AgentBilling) {
		b.externalBilling, b.externalOutbox, b.getExternalUser = billing, outbox, lookup
	}
}

// CallOutcome 是一次调用的产出，结算按它算用量。
type CallOutcome struct {
	Result     *llmgateway.Result // 网关返回的结果；一个字都没收到时为 nil
	InputChars int                // 这次请求的输入总字数，上游没给用量时按它估输入 Token
	Err        error              // 调用失败、被取消或中断的原因；成功为 nil
	Meta       CallMeta           // 这次调用的用途、渠道和耗时，只用于事后分析，不参与计费
}

// CallMeta 是一次模型调用的观测信息。
type CallMeta struct {
	Mode          string        // admin 只记录用量，不扣积分
	Purpose       string        // main 对话、summary 摘要、title 命名、video 视频理解；为空按 main
	ChannelKey    string        // 实际走的渠道
	UpstreamModel string        // 实际调用的上游模型
	Latency       time.Duration // 从发出到收完
	TTFT          time.Duration // 首字耗时，没收到内容为 0
}

// SettleResult 是结算结果。
type SettleResult struct {
	Credits   int  // 按用量算出的应收积分
	Charged   int  // 实际扣的积分
	Estimated bool // Token 数是估的
	Shortfall bool // 用户余额不够，实扣小于应收

	InputTokens int // 这次调用送进模型的输入 Token 数（上游没给用量时是按字数估的），一个字都没收到时为 0
}

// Preflight 在发起调用前预检：本轮预算和用户可用积分，都要够付这次调用「最坏情况」的费用
// （输入按字数保守估，输出按模型的最大输出打满）。预检不加锁，只是尽早拦住明显不够的情况。
func (b *AgentBilling) Preflight(ctx context.Context, run *model.AgentRun, p modelcfg.Pricing, caps modelcfg.Capabilities, inputChars int) error {
	// 1. Agent 模型只能按 Token 计费，别的计费方式说明配置有问题，按模型不可用处理
	if p.Billing != modelcfg.BillingToken || p.Token == nil {
		return errcode.ErrAgentModelNA
	}
	if run.Mode == model.AgentModeAdmin {
		return nil
	}
	upper := modelcfg.Quote(p, caps, modelcfg.Spec{PromptChars: inputChars})
	// 2. 本轮预算：已花加上最坏情况不能超过预算；预算为 0 表示不限制，只看下面的账户积分
	if run.BudgetCredits > 0 && upper > run.BudgetCredits-run.SpentCredits {
		return errcode.ErrAgentOverBudget
	}
	// 3. 用户可用积分：外部计费开启时余额在 RainMind，查内网 balance 并对齐成 int 原值；
	// 失败不拦（保守放行），真正的拦截由 Begin 里的 CreateAndCharge 402 兑现
	if b.externalBilling != nil {
		externalID, err := b.getExternalUser(ctx, run.UserID)
		if err != nil {
			return fmt.Errorf("获取外部用户 ID 失败: %w", err)
		}
		if externalID == "" {
			return errcode.ErrInsufficientCredits.WithMsg("该账号尚未关联外部积分账户")
		}
		wallet, err := b.externalBilling.Balance(ctx, externalID)
		if err != nil {
			return fmt.Errorf("外部计费余额预检失败: %w", err)
		}
		if int(math.Floor(wallet.Balance)) < upper {
			return errcode.ErrInsufficientCredits
		}
		return nil
	}
	// 本地计费：没有账户和不够一样处理
	avail, err := b.repo.AvailableCredits(ctx, run.UserID)
	if errors.Is(err, repository.ErrNotFound) || (err == nil && avail < upper) {
		return errcode.ErrInsufficientCredits
	}
	return err
}

// Begin 为即将发起的调用创建一条待结算记录，返回的记录用于后面的 Settle。
// Begin 为即将发起的调用创建一条待结算记录，返回的记录用于后面的 Settle。
// 外部计费开启时：创建记录后立即在微事务内完成 CreateAndCharge + BindInTx；
// 若扣款失败（402 余额不足）删除调用记录并返回 ErrInsufficientCredits。
func (b *AgentBilling) Begin(ctx context.Context, run *model.AgentRun, modelKey string, p modelcfg.Pricing, caps modelcfg.Capabilities, inputChars int) (*model.AgentModelCall, error) {
	c := &model.AgentModelCall{RunID: run.ID, UserID: run.UserID, CanvasID: run.CanvasID, ModelKey: modelKey, Status: model.ModelCallPending}
	if err := b.repo.CreateModelCall(ctx, c); err != nil {
		return nil, err
	}

	if b.externalBilling != nil && run.Mode != model.AgentModeAdmin {
		upper := modelcfg.Quote(p, caps, modelcfg.Spec{PromptChars: inputChars})
		if upper < 1 {
			upper = 1
		}
		externalID, err := b.getExternalUser(ctx, run.UserID)
		if err != nil {
			return nil, fmt.Errorf("获取外部用户 ID 失败: %w", err)
		}
		if externalID == "" {
			return nil, errcode.ErrInsufficientCredits.WithMsg("该账号尚未关联外部积分账户")
		}
		chargeResult, err := b.externalBilling.CreateAndCharge(ctx, rainmind.ChargeInput{
			ExternalUserID: externalID,
			Amount:         upper,
			Model:          modelKey,
			UsageKind:      "api",
			Description:    "Agent 对话",
			IdempotencyKey: fmt.Sprintf("agent:call:%d", c.ID),
		})
		if err != nil {
			if rainmind.IsQuotaExceeded(err) {
				return nil, errcode.ErrInsufficientCredits
			}
			return nil, fmt.Errorf("Agent 外部扣款失败: %w", err)
		}
		// 微事务：BindInTx 绑定意图到 callID
		db := b.repo.GormDB()
		if err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			return b.externalBilling.BindInTx(ctx, tx, chargeResult.IntentID, chargeResult.ChargeID, chargeResult.ChargedAmount, c.ID, "agent_call")
		}); err != nil {
			if errors.Is(err, rainmind.ErrBindConflict) {
				return nil, errcode.ErrInternal.WithMsg("Agent 计费绑定冲突，请重试")
			}
			if cErr := b.externalBilling.Compensate(ctx, chargeResult.IntentID); cErr != nil {
				logger.Error("Agent 外部计费补偿失败", zap.String("intent_id", chargeResult.IntentID), zap.Error(cErr))
			}
			return nil, fmt.Errorf("Agent 外部计费绑定失败: %w", err)
		}
	}

	return c, nil
}

// Settle 在调用结束后（成功、失败、取消、中断都一样）按实际用量结算。
// 上游给了用量就用它；没给就按字数估（1 字 = 1 Token，偏保守），并在记录上标出是估的。
// 一个字都没收到时不收费，只记下原因。实扣额记入本轮已花。
func (b *AgentBilling) Settle(ctx context.Context, run *model.AgentRun, call *model.AgentModelCall, p modelcfg.Pricing, out CallOutcome) (*SettleResult, error) {
	out.Meta.Mode = run.Mode
	res, err := b.SettleExternal(ctx, call, p, out)
	if err != nil {
		return nil, err
	}
	if res.Charged > 0 {
		if err := b.repo.AddRunUsage(ctx, run.ID, 0, res.Charged); err != nil {
			return nil, err
		}
	}
	return res, nil
}

// SettleExternal 同 Settle，但不更新运行的已花积分：运行记录不在 Go 里（上下文模式）时用它，
// 本轮已花的积分由 Go 按调用记录累加（见 RunUsageSource）。
// 外部计费开启时跳过本地 chargeCredits，改为 SettleInTx + 触发 Outbox。
func (b *AgentBilling) SettleExternal(ctx context.Context, call *model.AgentModelCall, p modelcfg.Pricing, out CallOutcome) (*SettleResult, error) {
	in := repository.SettleCallInput{CallID: call.ID, UserID: call.UserID, Error: callError(out.Err),
		Purpose: firstNonEmpty(out.Meta.Purpose, "main"), ChannelKey: out.Meta.ChannelKey, UpstreamModel: out.Meta.UpstreamModel,
		LatencyMs: int(out.Meta.Latency.Milliseconds()), TTFTMs: int(out.Meta.TTFT.Milliseconds()),
		SkipLocalCharge: b.externalBilling != nil && out.Meta.Mode != model.AgentModeAdmin,
	}
	if out.Result != nil {
		r := out.Result
		in.StopReason = r.FinishReason
		if r.UsageMissing {
			in.UsageEstimated = true
			in.InputTokens, in.OutputTokens = out.InputChars, outputChars(r)
		} else {
			in.InputTokens, in.OutputTokens, in.CachedTokens = r.Usage.InputTokens, r.Usage.OutputTokens, r.Usage.CachedTokens
		}
		in.Credits = modelcfg.TokenCost(p, in.InputTokens, in.OutputTokens)
		if out.Meta.Mode == model.AgentModeAdmin {
			in.Credits = 0
		}
	}
	settled, err := b.repo.SettleModelCall(ctx, in)
	if err != nil {
		return nil, err
	}

	// 外部计费：按实际用量 SettleInTx
	if b.externalBilling != nil && out.Meta.Mode != model.AgentModeAdmin && in.Credits > 0 {
		intentID, err := b.externalBilling.FindIntentIDByBizID(ctx, "agent_call", call.ID)
		if err != nil {
			logger.Error("Agent 外部计费查找意图失败", zap.Uint64("agent_intent", call.ID), zap.Error(err))
		} else if intentID != "" {
			db := b.repo.GormDB()
			txErr := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				return b.externalBilling.SettleInTx(ctx, tx, intentID, in.Credits)
			})
			if txErr != nil && !errors.Is(txErr, rainmind.ErrIntentNotBound) {
				logger.Error("Agent 外部计费结算失败", zap.String("intent_id", intentID), zap.Error(txErr))
			}
			if b.externalOutbox != nil {
				b.externalOutbox.Trigger()
			}
		}
	}

	return &SettleResult{Credits: settled.Credits, Charged: settled.Charged, Estimated: in.UsageEstimated, Shortfall: settled.Charged < settled.Credits, InputTokens: in.InputTokens}, nil
}

// outputChars 估输出：正文、思考内容和工具调用参数的字数之和。
func outputChars(r *llmgateway.Result) int {
	n := utf8.RuneCountInString(r.Text) + utf8.RuneCountInString(r.Thinking)
	for _, c := range r.ToolCalls {
		n += utf8.RuneCountInString(c.Arguments)
	}
	return n
}

// callError 把调用错误转成记在记录上的短说明：取消、空闲超时用固定文案，上游错误用它自带的（已脱敏），其余截断。
func callError(err error) string {
	var ue *llmgateway.UpstreamError
	switch {
	case err == nil:
		return ""
	case errors.Is(err, context.Canceled):
		return "已取消"
	case errors.Is(err, llmgateway.ErrIdleTimeout):
		return "上游长时间没有响应"
	case errors.Is(err, llmgateway.ErrStreamTruncated):
		return "上游响应中断"
	case errors.Is(err, llmgateway.ErrContentStall):
		return "模型长时间没有产出正文"
	case errors.As(err, &ue):
		return truncateRunes(ue.Message, maxCallErrorRunes)
	}
	return truncateRunes(err.Error(), maxCallErrorRunes)
}

// truncateRunes 按字数截断。
func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}
