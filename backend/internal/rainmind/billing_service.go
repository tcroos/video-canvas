package rainmind

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// 计费意图的 7 个核心状态 + cancelling 过渡态。
const (
	StatusCharging      = "charging"
	StatusFailed        = "failed"
	StatusBound         = "bound"
	StatusSettled       = "settled"
	StatusRefundPending = "refund_pending"
	StatusCancelling    = "cancelling"
	StatusCancelled     = "cancelled"
	StatusManualReview  = "manual_review"
)

// ErrBindConflict 由 BindInTx 返回，表示条件更新影响行数为 0（意图已不在 charging 状态）。
// 调用方应让业务事务回滚。
var ErrBindConflict = errors.New("rainmind: bind conflict: intent no longer in charging state")

// ErrIntentNotBound 由 SettleInTx 返回，表示意图不在 bound 状态（已被并发结算或补偿）。
var ErrIntentNotBound = errors.New("rainmind: settle: intent not in bound state")

// BillingService 实现外部计费状态机原语。
// 严禁在任何原语内部开启新的 PG 事务；BindInTx / SettleInTx 由调用方在自己的事务里调用。
type BillingService struct {
	db     *gorm.DB
	client *Client
}

// NewBillingService 创建计费服务。
func NewBillingService(db *gorm.DB, client *Client) *BillingService {
	return &BillingService{db: db, client: client}
}

// Balance 查询 RainMind 用户积分余额。
func (s *BillingService) Balance(ctx context.Context, externalUserID string) (*BalanceResp, error) {
	return s.client.GetBalance(ctx, externalUserID)
}

// ChargeInput 是 CreateAndCharge 的入参，金额为连镜 int 积分原值。
type ChargeInput struct {
	ExternalUserID string
	Amount         int    // 连镜积分，≥1
	Model          string // ≤160
	UsageKind      string // "api"|"image"|"video"|"audio"|"text"
	Description    string // ≤120
	IdempotencyKey string // 本次计费的幂等键，调用方生成
}

// ChargeResult 是 CreateAndCharge 成功后的返回值。
type ChargeResult struct {
	IntentID      string // billing_intents.id，传给后续 BindInTx
	ChargeID      string // RainMind recordId，传给 BindInTx
	ChargedAmount int    // RainMind 实际扣除积分（向下取整，1:1 原值）
}

// CreateAndCharge 在 billing_intents 建 charging 记录，然后调用 RainMind /charge（事务外 HTTP）：
//   - 400/401/402/404 → 意图置 failed，原样包装错误返回（402 对应积分不足，调用方透出给上层）；
//   - 5xx/超时        → 意图保留 charging（Outbox 孤儿扫描清理），返回错误；
//   - 200             → 返回 ChargeResult，调用方须在自己的 PG 事务里调用 BindInTx。
//
// 严禁在 PG 事务内调用。
func (s *BillingService) CreateAndCharge(ctx context.Context, input ChargeInput) (*ChargeResult, error) {
	id := uuid.New().String()
	err := s.db.WithContext(ctx).Exec(`
		INSERT INTO billing_intents
		  (id, external_user_id, amount, model, usage_kind, description, idempotency_key)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		id,
		input.ExternalUserID,
		input.Amount,
		truncate(input.Model, 160),
		truncate(input.UsageKind, 32),
		truncate(input.Description, 120),
		input.IdempotencyKey,
	).Error
	if err != nil {
		return nil, fmt.Errorf("rainmind: create billing intent: %w", err)
	}

	resp, httpErr := s.client.Charge(ctx, ChargeReq{
		UserID:         input.ExternalUserID,
		Amount:         float64(input.Amount),
		Model:          input.Model,
		UsageKind:      input.UsageKind,
		Description:    input.Description,
		IdempotencyKey: input.IdempotencyKey,
	})
	if httpErr != nil {
		if IsDefinitiveFailure(httpErr) {
			// 确定性失败：标记 failed，并返回（调用方可以检查 IsQuotaExceeded）
			_ = s.db.WithContext(ctx).Exec(
				`UPDATE billing_intents SET status=?, updated_at=now() WHERE id=?`,
				StatusFailed, id,
			).Error
		}
		// 5xx / 超时：保留 charging，让 Outbox 孤儿扫描处理
		return nil, fmt.Errorf("rainmind: charge: %w", httpErr)
	}

	return &ChargeResult{
		IntentID:      id,
		ChargeID:      resp.RecordID,
		ChargedAmount: int(math.Floor(resp.ChargedAmount)),
	}, nil
}

// BindInTx 必须在调用方的 PG 事务内执行。
// 以 WHERE id=intentID AND status='charging' 的条件更新原子地将状态推进到 bound，
// 同时记录关联的业务单据 ID（bizID）和类型（bizType：task/drama_job/mkt_run/agent_call 等）。
// 若 RowsAffected==0（意图已被 Outbox 孤儿扫描抢占），返回 ErrBindConflict，调用方应让事务回滚。
func (s *BillingService) BindInTx(ctx context.Context, tx *gorm.DB, intentID, chargeID string, charged int, bizID uint64, bizType string) error {
	res := tx.WithContext(ctx).Exec(
		`UPDATE billing_intents SET status=?, rainmind_charge_id=?, charged=?, task_id=?, biz_type=?, updated_at=now()
		 WHERE id=? AND status=?`,
		StatusBound, chargeID, charged, int64(bizID), bizType, intentID, StatusCharging,
	)
	if res.Error != nil {
		return fmt.Errorf("rainmind: bind intent: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return ErrBindConflict
	}
	return nil
}

// FindIntentIDByBizID 按业务类型和业务单据 ID 查找关联的计费意图 ID。
// 一个业务单据至多一个非 failed/cancelled/manual_review 的活跃意图。
// 不存在时返回 ""，nil。
func (s *BillingService) FindIntentIDByBizID(ctx context.Context, bizType string, bizID uint64) (string, error) {
	var id string
	err := s.db.WithContext(ctx).Raw(
		`SELECT id FROM billing_intents WHERE biz_type=? AND task_id=? AND status NOT IN (?,?,?) LIMIT 1`,
		bizType, int64(bizID), StatusFailed, StatusCancelled, StatusManualReview,
	).Scan(&id).Error
	if err != nil {
		return "", fmt.Errorf("rainmind: find intent by %s/%d: %w", bizType, bizID, err)
	}
	return id, nil
}

// FindIntentIDByTaskID 按连镜任务 ID 查找关联的计费意图 ID（generation task 专用）。
func (s *BillingService) FindIntentIDByTaskID(ctx context.Context, taskID uint64) (string, error) {
	return s.FindIntentIDByBizID(ctx, "task", taskID)
}

// SettleInTx 必须在调用方的 PG 事务内执行（通常在任务结算事务里）。
// actualCharged = clamp(rawCost, 0, intent.Amount)
// refundAmount  = intent.Amount - actualCharged
// refundAmount>0 → refund_pending；否则 → settled。
// 若 RowsAffected==0（意图不在 bound），返回错误让上层决策。
func (s *BillingService) SettleInTx(ctx context.Context, tx *gorm.DB, intentID string, rawCost int) error {
	// 全部逻辑用一条 SQL 完成，避免额外 SELECT
	res := tx.WithContext(ctx).Exec(`
		UPDATE billing_intents SET
			status        = CASE WHEN GREATEST(?, 0) >= amount THEN ? ELSE ? END,
			charged       = LEAST(GREATEST(?, 0), amount),
			refund_amount = GREATEST(0, amount - GREATEST(?, 0)),
			updated_at    = now()
		WHERE id=? AND status=?`,
		rawCost, StatusSettled, StatusRefundPending,
		rawCost,
		rawCost,
		intentID, StatusBound,
	)
	if res.Error != nil {
		return fmt.Errorf("rainmind: settle intent: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		return ErrIntentNotBound
	}
	return nil
}

// Compensate 在本地建任务事务失败后（事务外）调用，将 bound 意图置 refund_pending（全额退款）。
// 若意图已不在 bound，说明它已经被正常结算或其它路径处理，不视为错误（幂等）。
func (s *BillingService) Compensate(ctx context.Context, intentID string) error {
	err := s.db.WithContext(ctx).Exec(
		`UPDATE billing_intents
		 SET status=?, refund_amount=amount, updated_at=now()
		 WHERE id=? AND status=?`,
		StatusRefundPending, intentID, StatusBound,
	).Error
	if err != nil {
		return fmt.Errorf("rainmind: compensate intent %s: %w", intentID, err)
	}
	return nil
}

// --- helpers ---

func truncate(s string, max int) string {
	r := []rune(s)
	if len(r) > max {
		return string(r[:max])
	}
	return s
}

// nextRetryDelay 返回第 n 次重试（从 0 开始）的等待时长，上限 1 小时。
func nextRetryDelay(retryCount int) time.Duration {
	const base = 30 * time.Second
	const cap = time.Hour
	d := base * (1 << uint(retryCount))
	if d > cap || retryCount >= 8 {
		return cap
	}
	return d
}
