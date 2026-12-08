package rainmind

import (
	"context"
	"time"

	"go.uber.org/zap"
	"gorm.io/gorm"

	"video-canvas/internal/pkg/logger"
)

const (
	// outboxBatchLimit 是每次扫描每类任务的最大处理条数，防止单批过大。
	outboxBatchLimit = 100
	// orphanAge 是判定 charging 意图为孤儿的最小年龄。
	orphanAge = 60 * time.Second
)

// Outbox 是计费意图的异步退款处理循环：
//   - 每 interval 扫描 refund_pending 和 cancelling；
//   - 由 Trigger 支持事务提交后即时触发（best-effort，不阻塞）；
//   - 周期性检查超龄 charging（孤儿）并抢占为 cancelling。
type Outbox struct {
	db      *gorm.DB
	client  *Client
	trigger chan struct{}
}

// NewOutbox 创建 Outbox，db 和 client 须已初始化。
func NewOutbox(db *gorm.DB, client *Client) *Outbox {
	return &Outbox{db: db, client: client, trigger: make(chan struct{}, 1)}
}

// Trigger 发送即时扫描信号（非阻塞）。在业务事务提交后调用以减少退款延迟。
func (o *Outbox) Trigger() {
	select {
	case o.trigger <- struct{}{}:
	default:
	}
}

// Run 运行 Outbox 主循环，直到 ctx 取消。interval 建议 30s。
func (o *Outbox) Run(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			o.scan(ctx)
		case <-o.trigger:
			o.scan(ctx)
		}
	}
}

func (o *Outbox) scan(ctx context.Context) {
	o.processRefundPending(ctx)
	o.processCancelling(ctx)
	o.claimOrphans(ctx)
}

// --- refund_pending ---

type refundRow struct {
	ID             string
	ExternalUserID string
	RefundAmount   int
	Model          string
	UsageKind      string
	Description    string
	IdempotencyKey string
	RetryCount     int
}

func (o *Outbox) processRefundPending(ctx context.Context) {
	var rows []refundRow
	err := o.db.WithContext(ctx).Raw(`
		SELECT id, external_user_id, refund_amount, model, usage_kind, description, idempotency_key, retry_count
		FROM billing_intents
		WHERE status = ? AND next_retry_at <= now()
		LIMIT ?`, StatusRefundPending, outboxBatchLimit).Scan(&rows).Error
	if err != nil {
		logger.Error("outbox: 查询 refund_pending 失败", zap.Error(err))
		return
	}
	for _, r := range rows {
		o.doRefund(ctx, r)
	}
}

func (o *Outbox) doRefund(ctx context.Context, r refundRow) {
	_, err := o.client.Refund(ctx, RefundReq{
		UserID:               r.ExternalUserID,
		Amount:               float64(r.RefundAmount),
		Model:                r.Model,
		UsageKind:            r.UsageKind,
		Description:          r.Description,
		IdempotencyKey:       "refund:" + r.ID,
		SourceIdempotencyKey: r.IdempotencyKey,
	})
	o.applyRefundResult(ctx, r.ID, r.RetryCount, err)
}

func (o *Outbox) applyRefundResult(ctx context.Context, id string, retryCount int, err error) {
	if err == nil {
		if e := o.db.WithContext(ctx).Exec(
			`UPDATE billing_intents SET status=?, updated_at=now() WHERE id=?`, StatusSettled, id,
		).Error; e != nil {
			logger.Error("outbox: 置 settled 失败", zap.String("intent_id", id), zap.Error(e))
		}
		return
	}
	if IsConflict(err) || IsBadRequest(err) {
		if e := o.db.WithContext(ctx).Exec(
			`UPDATE billing_intents SET status=?, updated_at=now() WHERE id=?`, StatusManualReview, id,
		).Error; e != nil {
			logger.Error("outbox: 置 manual_review 失败", zap.String("intent_id", id), zap.Error(e))
		}
		logger.Warn("outbox: 退款被 RainMind 拒绝，转人工审核", zap.String("intent_id", id), zap.Error(err))
		return
	}
	// 5xx / 超时：指数退避
	delay := nextRetryDelay(retryCount)
	if e := o.db.WithContext(ctx).Exec(
		`UPDATE billing_intents SET retry_count=retry_count+1, next_retry_at=now()+?::interval, updated_at=now() WHERE id=?`,
		delay.String(), id,
	).Error; e != nil {
		logger.Error("outbox: 更新重试计数失败", zap.String("intent_id", id), zap.Error(e))
	}
	logger.Warn("outbox: 退款暂时失败，退避重试", zap.String("intent_id", id), zap.Duration("delay", delay), zap.Error(err))
}

// --- cancelling ---

type cancelRow struct {
	ID             string
	ExternalUserID string
	Amount         int
	Model          string
	UsageKind      string
	Description    string
	IdempotencyKey string
	RetryCount     int
}

func (o *Outbox) processCancelling(ctx context.Context) {
	var rows []cancelRow
	err := o.db.WithContext(ctx).Raw(`
		SELECT id, external_user_id, amount, model, usage_kind, description, idempotency_key, retry_count
		FROM billing_intents
		WHERE status = ? AND next_retry_at <= now()
		LIMIT ?`, StatusCancelling, outboxBatchLimit).Scan(&rows).Error
	if err != nil {
		logger.Error("outbox: 查询 cancelling 失败", zap.Error(err))
		return
	}
	for _, r := range rows {
		o.doCancel(ctx, r)
	}
}

func (o *Outbox) doCancel(ctx context.Context, r cancelRow) {
	_, err := o.client.Refund(ctx, RefundReq{
		UserID:               r.ExternalUserID,
		Amount:               float64(r.Amount),
		Model:                r.Model,
		UsageKind:            r.UsageKind,
		Description:          r.Description,
		IdempotencyKey:       "cancel:" + r.ID,
		SourceIdempotencyKey: r.IdempotencyKey,
	})
	if err == nil || IsNotFound(err) {
		// 200 或 404（原 charge 从未成功）均视为已撤销
		if e := o.db.WithContext(ctx).Exec(
			`UPDATE billing_intents SET status=?, updated_at=now() WHERE id=?`, StatusCancelled, r.ID,
		).Error; e != nil {
			logger.Error("outbox: 置 cancelled 失败", zap.String("intent_id", r.ID), zap.Error(e))
		}
		return
	}
	if IsConflict(err) || IsBadRequest(err) {
		if e := o.db.WithContext(ctx).Exec(
			`UPDATE billing_intents SET status=?, updated_at=now() WHERE id=?`, StatusManualReview, r.ID,
		).Error; e != nil {
			logger.Error("outbox: 取消置 manual_review 失败", zap.String("intent_id", r.ID), zap.Error(e))
		}
		logger.Warn("outbox: 孤儿取消被拒绝，转人工审核", zap.String("intent_id", r.ID), zap.Error(err))
		return
	}
	// 5xx / 超时：指数退避（保持 cancelling，更新 next_retry_at）
	delay := nextRetryDelay(r.RetryCount)
	if e := o.db.WithContext(ctx).Exec(
		`UPDATE billing_intents SET retry_count=retry_count+1, next_retry_at=now()+?::interval, updated_at=now() WHERE id=?`,
		delay.String(), r.ID,
	).Error; e != nil {
		logger.Error("outbox: 更新孤儿重试计数失败", zap.String("intent_id", r.ID), zap.Error(e))
	}
}

// --- orphan detection ---

func (o *Outbox) claimOrphans(ctx context.Context) {
	var ids []string
	err := o.db.WithContext(ctx).Raw(`
		SELECT id FROM billing_intents
		WHERE status = ? AND created_at < now() - ?::interval
		LIMIT ?`, StatusCharging, orphanAge.String(), outboxBatchLimit).Scan(&ids).Error
	if err != nil {
		logger.Error("outbox: 查询孤儿 charging 失败", zap.Error(err))
		return
	}
	for _, id := range ids {
		o.claimOrphan(ctx, id)
	}
}

func (o *Outbox) claimOrphan(ctx context.Context, id string) {
	// 原子抢占：WHERE status='charging' 防止与 BindInTx 竞争
	res := o.db.WithContext(ctx).Exec(
		`UPDATE billing_intents SET status=?, updated_at=now() WHERE id=? AND status=?`,
		StatusCancelling, id, StatusCharging,
	)
	if res.Error != nil {
		logger.Error("outbox: 抢占孤儿 charging 失败", zap.String("intent_id", id), zap.Error(res.Error))
		return
	}
	if res.RowsAffected == 0 {
		// 已被 BindInTx 推进，不再是孤儿
		return
	}
	// 立即触发 processCancelling 对该条记录的处理（next_retry_at 默认 now()）
	o.claimOrphanCancel(ctx, id)
}

func (o *Outbox) claimOrphanCancel(ctx context.Context, id string) {
	var r cancelRow
	err := o.db.WithContext(ctx).Raw(`
		SELECT id, external_user_id, amount, model, usage_kind, description, idempotency_key, retry_count
		FROM billing_intents WHERE id=? AND status=?`, id, StatusCancelling).Scan(&r).Error
	if err != nil || r.ID == "" {
		return
	}
	o.doCancel(ctx, r)
}
