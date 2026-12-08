// Package rainmind 实现连镜 Go 后端对 RainMind 外部计费接口（/api/internal/billing/*）的接入：
// 计费意图状态机、HTTP 客户端与退款 Outbox。
//
// 表结构不占用 backend/migrations/ 官方编号，由 EnsureSchema 在官方迁移之后幂等执行。
package rainmind

import (
	"context"
	"fmt"

	"gorm.io/gorm"
)

// schemaDDL 是 EnsureSchema 依序执行的语句：每条都必须幂等（IF NOT EXISTS / IF NOT EXISTS 列），
// 重复启动、多实例同时执行都安全。
var schemaDDL = []string{
	// M1 SSO：RainMind 外部用户 ID（原 0087 迁移内容收敛至此）
	`ALTER TABLE users ADD COLUMN IF NOT EXISTS external_user_id text`,
	`CREATE UNIQUE INDEX IF NOT EXISTS users_external_user_id_uidx ON users (external_user_id)`,

	// M2-B：计费意图（7 态状态机 + Outbox 重试）
	`CREATE TABLE IF NOT EXISTS billing_intents (
		id                  TEXT        PRIMARY KEY,
		external_user_id    TEXT        NOT NULL,
		amount              INTEGER     NOT NULL CHECK (amount > 0),
		status              VARCHAR(32) NOT NULL DEFAULT 'charging'
			CHECK (status IN ('charging','failed','bound','settled',
			                  'refund_pending','cancelling','cancelled','manual_review')),
		rainmind_charge_id  TEXT        NOT NULL DEFAULT '',
		charged             INTEGER     NOT NULL DEFAULT 0 CHECK (charged >= 0),
		refund_amount       INTEGER     NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
		model               VARCHAR(160) NOT NULL DEFAULT '',
		usage_kind          VARCHAR(32) NOT NULL DEFAULT '',
		description         VARCHAR(120) NOT NULL DEFAULT '',
		idempotency_key     TEXT        NOT NULL,
		retry_count         INTEGER     NOT NULL DEFAULT 0,
		next_retry_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
		created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
		updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS billing_intents_idempotency_key_uidx ON billing_intents (idempotency_key)`,
	// M2-B step 2：关联到连镜生成任务 ID（BIGSERIAL 范围内 ≤ int64_max，兼容 BIGINT）
	`ALTER TABLE billing_intents ADD COLUMN IF NOT EXISTS task_id BIGINT`,
	`CREATE INDEX IF NOT EXISTS billing_intents_task_id_idx ON billing_intents (task_id) WHERE task_id IS NOT NULL`,
	// M2-B step 3：业务类型区分（task / drama_job / mkt_run / mkt_adapt / agent_call / drama_adapt）
	`ALTER TABLE billing_intents ADD COLUMN IF NOT EXISTS biz_type VARCHAR(32) NOT NULL DEFAULT 'task'`,
	`CREATE INDEX IF NOT EXISTS billing_intents_biz_idx ON billing_intents (biz_type, task_id) WHERE task_id IS NOT NULL`,
	// Outbox 扫描：refund_pending / cancelling 按 next_retry_at 取
	`CREATE INDEX IF NOT EXISTS billing_intents_pending_retry_idx
		ON billing_intents (status, next_retry_at) WHERE status IN ('refund_pending','cancelling')`,
	// 孤儿检测：charging 且创建超过阈值
	`CREATE INDEX IF NOT EXISTS billing_intents_charging_orphan_idx
		ON billing_intents (created_at) WHERE status = 'charging'`,
}

// EnsureSchema 幂等地创建 rainmind 接入所需的表结构。必须在官方 migration.Run 之后调用
//（官方迁移建好 users 表后才能给它加列）。
func EnsureSchema(ctx context.Context, db *gorm.DB) error {
	for _, stmt := range schemaDDL {
		if err := db.WithContext(ctx).Exec(stmt).Error; err != nil {
			return fmt.Errorf("rainmind schema (%.60s...): %w", stmt, err)
		}
	}
	return nil
}
