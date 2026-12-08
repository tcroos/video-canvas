package rainmind

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

// --- 测试用 RainMind HTTP 模拟 ---

type fakeRainMind struct {
	mu sync.Mutex
	// charge 行为
	chargeStatus int    // 0 = 成功（默认）
	chargeBody   string // 成功时覆盖响应体（可选）
	// refund 行为：按 sourceIdempotencyKey 前缀分派
	refundStatus map[string]int // key: sourceIdempotencyKey, value: HTTP status
	// 记录
	charges   []ChargeReq
	refunds   []RefundReq
	balances  []string
	failFirst int // 前 N 次 charge 返回 500
	chargeN   int
}

func (f *fakeRainMind) handler(t *testing.T) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/internal/billing/balance", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-internal-billing-secret") == "" {
			w.WriteHeader(401)
			return
		}
		f.mu.Lock()
		f.balances = append(f.balances, r.URL.Query().Get("userId"))
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"userId":%q,"balance":10.0,"permanentBalance":8.0,"dailyBalance":2.0,"dailyExpiresAt":"2026-12-09T00:00:00Z"}`, r.URL.Query().Get("userId"))
	})
	mux.HandleFunc("POST /api/internal/billing/charge", func(w http.ResponseWriter, r *http.Request) {
		var req ChargeReq
		_ = json.NewDecoder(r.Body).Decode(&req)
		f.mu.Lock()
		f.chargeN++
		n := f.chargeN
		f.charges = append(f.charges, req)
		f.mu.Unlock()
		status := 200
		if f.chargeStatus != 0 {
			status = f.chargeStatus
		}
		if f.failFirst > 0 && n <= f.failFirst {
			status = 500
		}
		if status != 200 {
			w.WriteHeader(status)
			fmt.Fprintf(w, `{"error":"mock"}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"userId":%q,"recordId":"rec_%d","chargedAmount":%g,"permanentCharged":%g,"dailyCharged":%g,"balance":0}`,
			req.UserID, n, req.Amount, req.Amount, 0.0)
	})
	mux.HandleFunc("POST /api/internal/billing/refund", func(w http.ResponseWriter, r *http.Request) {
		var req RefundReq
		_ = json.NewDecoder(r.Body).Decode(&req)
		f.mu.Lock()
		f.refunds = append(f.refunds, req)
		f.mu.Unlock()
		status := 200
		if s, ok := f.refundStatus[req.SourceIdempotencyKey]; ok {
			status = s
		}
		if status != 200 && status != 404 {
			w.WriteHeader(status)
			fmt.Fprintf(w, `{"error":"mock"}`)
			return
		}
		w.WriteHeader(status)
		w.Header().Set("Content-Type", "application/json")
		amount := req.Amount
		if status == 404 {
			amount = 0
		}
		fmt.Fprintf(w, `{"requestedAmount":%g,"refundedAmount":%g,"permanentRefunded":%g,"dailyRefunded":0,"expiredDailyAmount":0,"recordId":"ref_1"}`,
			req.Amount, amount, amount)
	})
	return mux
}

// --- 测试 DB（未设置 TEST_DATABASE_DSN 时跳过 DB 相关用例） ---

func testDB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_DSN")
	if dsn == "" {
		t.Skip("未设置 TEST_DATABASE_DSN，跳过 DB 集成用例")
	}
	admin, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: gormlogger.Default.LogMode(gormlogger.Silent)})
	if err != nil {
		t.Fatalf("连接测试库失败: %v", err)
	}
	schema := fmt.Sprintf("rm_test_%d", time.Now().UnixNano())
	if err := admin.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatalf("创建 schema 失败: %v", err)
	}
	t.Cleanup(func() {
		_ = admin.Exec("DROP SCHEMA " + schema + " CASCADE").Error
		sqlDB, _ := admin.DB()
		_ = sqlDB.Close()
	})
	db, err := gorm.Open(postgres.Open(dsn+" search_path="+schema), &gorm.Config{Logger: gormlogger.Default.LogMode(gormlogger.Silent)})
	if err != nil {
		t.Fatalf("连接 schema 失败: %v", err)
	}
	// 建最小 users 表 + EnsureSchema
	if err := db.Exec(`CREATE TABLE users (
		id BIGSERIAL PRIMARY KEY,
		external_user_id TEXT
	)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := EnsureSchema(context.Background(), db); err != nil {
		t.Fatalf("EnsureSchema 失败: %v", err)
	}
	return db
}

// --- 用例 ---

// 金额 1:1：发出的 amount 与收到的 chargedAmount 都是原值，不乘 100。
func TestAmountOneToOne(t *testing.T) {
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	c := NewClient(srv.URL, strings.Repeat("s", 32))
	resp, err := c.Charge(context.Background(), ChargeReq{UserID: "u1", Amount: 10, IdempotencyKey: "k1", Model: "m", UsageKind: "video", Description: "d"})
	if err != nil {
		t.Fatal(err)
	}
	if resp.ChargedAmount != 10.0 {
		t.Fatalf("chargedAmount = %g, want 10.0 (1:1, no ×100)", resp.ChargedAmount)
	}
	f.mu.Lock()
	sent := f.charges[0]
	f.mu.Unlock()
	if sent.Amount != 10.0 {
		t.Fatalf("sent amount = %g, want 10.0", sent.Amount)
	}
}

// GetBalance 响应字段驼峰解析。
func TestGetBalance(t *testing.T) {
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	c := NewClient(srv.URL, "secret")
	resp, err := c.GetBalance(context.Background(), "u1")
	if err != nil {
		t.Fatal(err)
	}
	if resp.Balance != 10.0 || resp.PermanentBalance != 8.0 || resp.DailyBalance != 2.0 {
		t.Fatalf("balance fields wrong: %+v", resp)
	}
}

// 错误分类。
func TestErrorClassification(t *testing.T) {
	f := &fakeRainMind{chargeStatus: 402}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	c := NewClient(srv.URL, "s")
	_, err := c.Charge(context.Background(), ChargeReq{UserID: "u1", Amount: 5, IdempotencyKey: "k", Model: "m", UsageKind: "video", Description: "d"})
	if !IsQuotaExceeded(err) {
		t.Fatalf("want 402 classified, got %v", err)
	}
	if !IsDefinitiveFailure(err) {
		t.Fatal("402 should be definitive")
	}
}

func nextRetryDelayBounds(t *testing.T) {
	t.Helper()
	if nextRetryDelay(0) != 30*time.Second {
		t.Fatal("retry 0 should be 30s")
	}
	if nextRetryDelay(1) != time.Minute {
		t.Fatal("retry 1 should be 60s")
	}
	if nextRetryDelay(10) != time.Hour {
		t.Fatal("retry 10 should cap at 1h")
	}
}

// === DB 集成用例（需要 TEST_DATABASE_DSN）===

// 完整正常流：CreateAndCharge → BindInTx → SettleInTx（无需退款）
func TestHappyPath_Settled(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	result, err := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u1", Amount: 10, Model: "m", UsageKind: "video", Description: "d", IdempotencyKey: "charge-k1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.ChargedAmount != 10 {
		t.Fatalf("want 10, got %d", result.ChargedAmount)
	}

	// BindInTx 成功
	var rowsOK int64
	tx := db.Begin()
	if err := svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 999, "task"); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	tx.Raw("SELECT count(*) FROM billing_intents WHERE id=? AND status=?", result.IntentID, StatusBound).Scan(&rowsOK)
	if rowsOK != 1 {
		tx.Rollback()
		t.Fatal("intent should be bound in tx")
	}
	tx.Commit()

	// SettleInTx 全额使用 → settled
	tx2 := db.Begin()
	if err := svc.SettleInTx(context.Background(), tx2, result.IntentID, 10); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
	tx2.Commit()

	var status string
	db.Raw("SELECT status FROM billing_intents WHERE id=?", result.IntentID).Scan(&status)
	if status != StatusSettled {
		t.Fatalf("want settled, got %s", status)
	}
}

// 部分使用 → refund_pending
func TestHappyPath_PartialRefund(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u2", Amount: 10, Model: "m", UsageKind: "image", Description: "d", IdempotencyKey: "charge-k2",
	})
	tx := db.Begin()
	_ = svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 998, "task")
	tx.Commit()

	tx2 := db.Begin()
	_ = svc.SettleInTx(context.Background(), tx2, result.IntentID, 6) // 用了 6，退 4
	tx2.Commit()

	var row struct {
		Status       string
		Charged      int
		RefundAmount int
	}
	db.Raw("SELECT status, charged, refund_amount FROM billing_intents WHERE id=?", result.IntentID).Scan(&row)
	if row.Status != StatusRefundPending {
		t.Fatalf("want refund_pending, got %s", row.Status)
	}
	if row.Charged != 6 || row.RefundAmount != 4 {
		t.Fatalf("charged=%d refund_amount=%d, want 6/4", row.Charged, row.RefundAmount)
	}
}

// 402 → 置 failed，并返回 QuotaExceeded 错误
func TestCharge_402_MarkedFailed(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{chargeStatus: 402}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	_, err := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u3", Amount: 5, Model: "m", UsageKind: "api", Description: "d", IdempotencyKey: "charge-k3",
	})
	if !IsQuotaExceeded(err) {
		t.Fatalf("want 402, got %v", err)
	}

	var status string
	db.Raw("SELECT status FROM billing_intents ORDER BY created_at DESC LIMIT 1").Scan(&status)
	if status != StatusFailed {
		t.Fatalf("want failed, got %s", status)
	}
}

// 5xx → 意图保留 charging（Outbox 孤儿扫描清理）
func TestCharge_5xx_LeavesCharging(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{chargeStatus: 500}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	_, err := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u4", Amount: 5, Model: "m", UsageKind: "text", Description: "d", IdempotencyKey: "charge-k4",
	})
	if err == nil {
		t.Fatal("want error")
	}

	var status string
	db.Raw("SELECT status FROM billing_intents ORDER BY created_at DESC LIMIT 1").Scan(&status)
	if status != StatusCharging {
		t.Fatalf("want charging, got %s", status)
	}
}

// BindInTx 在孤儿已被 Outbox 抢占后必须失败。
func TestBindInTx_AfterOrphanClaimed(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u5", Amount: 10, Model: "m", UsageKind: "api", Description: "d", IdempotencyKey: "charge-k5",
	})
	// 模拟孤儿抢占：直接置 cancelling
	db.Exec("UPDATE billing_intents SET status=? WHERE id=?", StatusCancelling, result.IntentID)

	tx := db.Begin()
	err := svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 997, "task")
	tx.Rollback()
	if err != ErrBindConflict {
		t.Fatalf("want ErrBindConflict, got %v", err)
	}
}

// 孤儿孤立 → Outbox claimOrphan → /refund 200 → cancelled
func TestOrphan_200_Cancelled(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u6", Amount: 10, Model: "m", UsageKind: "api", Description: "d", IdempotencyKey: "charge-k6",
	})

	// 把 created_at 往前移 2 分钟，让孤儿扫描感知
	db.Exec("UPDATE billing_intents SET created_at = now() - interval '2 minutes' WHERE id=?", result.IntentID)

	outbox := NewOutbox(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	outbox.claimOrphans(context.Background())

	var status string
	db.Raw("SELECT status FROM billing_intents WHERE id=?", result.IntentID).Scan(&status)
	if status != StatusCancelled {
		t.Fatalf("want cancelled, got %s", status)
	}
}

// 孤儿 → /refund 404（从未扣款成功）→ cancelled
func TestOrphan_404_Cancelled(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{refundStatus: map[string]int{"charge-k7": 404}}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u7", Amount: 10, Model: "m", UsageKind: "api", Description: "d", IdempotencyKey: "charge-k7",
	})
	db.Exec("UPDATE billing_intents SET created_at = now() - interval '2 minutes' WHERE id=?", result.IntentID)

	outbox := NewOutbox(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	outbox.claimOrphans(context.Background())

	var status string
	db.Raw("SELECT status FROM billing_intents WHERE id=?", result.IntentID).Scan(&status)
	if status != StatusCancelled {
		t.Fatalf("want cancelled, got %s", status)
	}
}

// refund_pending → /refund 409 → manual_review
func TestRefundPending_409_ManualReview(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{refundStatus: map[string]int{"charge-k8": 409}}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	// 直接插入一个 refund_pending 意图
	db.Exec(`INSERT INTO billing_intents
		(id, external_user_id, amount, status, refund_amount, model, usage_kind, description, idempotency_key)
		VALUES ('intent-8','u8',10,'refund_pending',3,'m','api','d','charge-k8')`)

	outbox := NewOutbox(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	outbox.processRefundPending(context.Background())

	var status string
	db.Raw("SELECT status FROM billing_intents WHERE id='intent-8'").Scan(&status)
	if status != StatusManualReview {
		t.Fatalf("want manual_review, got %s", status)
	}
}

// refund_pending → /refund 500 → 指数退避（retry_count+1，next_retry_at 增加）
func TestRefundPending_5xx_Backoff(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{refundStatus: map[string]int{"charge-k9": 500}}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	db.Exec(`INSERT INTO billing_intents
		(id, external_user_id, amount, status, refund_amount, model, usage_kind, description, idempotency_key, retry_count, next_retry_at)
		VALUES ('intent-9','u9',10,'refund_pending',2,'m','api','d','charge-k9',0,now())`)

	var before time.Time
	db.Raw("SELECT next_retry_at FROM billing_intents WHERE id='intent-9'").Scan(&before)

	outbox := NewOutbox(db, NewClient(srv.URL, strings.Repeat("s", 32)))
	outbox.processRefundPending(context.Background())

	var row struct {
		RetryCount int
		NextRetry  time.Time `gorm:"column:next_retry_at"`
		Status     string
	}
	db.Raw("SELECT retry_count, next_retry_at, status FROM billing_intents WHERE id='intent-9'").Scan(&row)
	if row.RetryCount != 1 {
		t.Fatalf("want retry_count=1, got %d", row.RetryCount)
	}
	if !row.NextRetry.After(before) {
		t.Fatal("next_retry_at should advance")
	}
	if row.Status != StatusRefundPending {
		t.Fatalf("status should stay refund_pending on 5xx, got %s", row.Status)
	}
}

// EnsureSchema 幂等：重复调用不报错。
func TestEnsureSchema_Idempotent(t *testing.T) {
	db := testDB(t)
	if err := EnsureSchema(context.Background(), db); err != nil {
		t.Fatalf("second EnsureSchema failed: %v", err)
	}
}
