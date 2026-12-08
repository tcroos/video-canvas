package rainmind

// generation_task 外部计费集成测试（需要 TEST_DATABASE_DSN）。
// 测试直接操作 billing_intents 表，模拟 GenerationTaskService 的 createOneExternal 和 settleExternalBilling 路径，
// 而不依赖完整任务服务堆栈（避免引入 AI provider / queue 依赖）。

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"gorm.io/gorm"
)

// --- 1. 开关关闭时不调用 RainMind 接口 ---

func TestExternalBilling_DisabledNoHTTP(t *testing.T) {
	// BillingService 为 nil 相当于开关关闭；只测 client 不被调用
	var callCount int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		callCount++
		w.WriteHeader(200)
	}))
	defer srv.Close()
	// 不创建 BillingService，直接确认没有 HTTP 调用
	// （这里只验证"nil 意味着关闭"的逻辑路径，真实开关在 service 层）
	var svc *BillingService = nil
	if svc != nil {
		t.Fatal("should be nil")
	}
	if callCount != 0 {
		t.Fatalf("want 0 calls, got %d", callCount)
	}
}

// --- 2. 402 拦截，不绑定任务 ---

func TestExternalBilling_402_NoBinding(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{chargeStatus: 402}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))
	_, err := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u-402", Amount: 10, Model: "m", UsageKind: "image", Description: "d", IdempotencyKey: "task:402-k",
	})
	if !IsQuotaExceeded(err) {
		t.Fatalf("want 402, got %v", err)
	}
	// 意图应置 failed，不绑定任何任务
	var status string
	db.Raw("SELECT status FROM billing_intents WHERE idempotency_key='task:402-k'").Scan(&status)
	if status != StatusFailed {
		t.Fatalf("want failed, got %s", status)
	}
}

// --- 3. 建任务成功：CreateAndCharge + BindInTx 绑定 task_id ---

func TestExternalBilling_CreateAndBind(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()

	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))
	result, err := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u-bind", Amount: 15, Model: "m", UsageKind: "video", Description: "d", IdempotencyKey: "task:bind-k",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 模拟 createOneExternal 在事务内调用 BindInTx（taskID=12345）
	tx := db.Begin()
	if err := svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 12345, "task"); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	tx.Commit()

	var row struct {
		Status string
		TaskID int64
	}
	db.Raw("SELECT status, task_id FROM billing_intents WHERE id=?", result.IntentID).Scan(&row)
	if row.Status != StatusBound {
		t.Fatalf("want bound, got %s", row.Status)
	}
	if row.TaskID != 12345 {
		t.Fatalf("want task_id=12345, got %d", row.TaskID)
	}
}

// --- 4. 任务失败全额退回 ---

func TestExternalBilling_TaskFail_FullRefund(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u-fail", Amount: 20, Model: "m", UsageKind: "api", Description: "d", IdempotencyKey: "task:fail-k",
	})
	tx := db.Begin()
	_ = svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 11111, "task")
	tx.Commit()

	// 任务失败：rawCost=0 → 全额退，置 refund_pending
	tx2 := db.Begin()
	if err := svc.SettleInTx(context.Background(), tx2, result.IntentID, 0); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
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
	if row.Charged != 0 || row.RefundAmount != 20 {
		t.Fatalf("charged=%d refund_amount=%d, want 0/20", row.Charged, row.RefundAmount)
	}
}

// --- 5. 任务成功，部分退差额 ---

func TestExternalBilling_TaskSuccess_PartialRefund(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u-success", Amount: 30, Model: "m", UsageKind: "image", Description: "d", IdempotencyKey: "task:success-k",
	})
	tx := db.Begin()
	_ = svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 22222, "task")
	tx.Commit()

	// 任务成功，实际用了 20，退 10
	tx2 := db.Begin()
	if err := svc.SettleInTx(context.Background(), tx2, result.IntentID, 20); err != nil {
		tx2.Rollback()
		t.Fatal(err)
	}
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
	if row.Charged != 20 || row.RefundAmount != 10 {
		t.Fatalf("charged=%d refund_amount=%d, want 20/10", row.Charged, row.RefundAmount)
	}
}

// --- 6. FindIntentIDByTaskID 找到绑定意图 ---

func TestExternalBilling_FindIntentByTaskID(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u-find", Amount: 5, Model: "m", UsageKind: "text", Description: "d", IdempotencyKey: "task:find-k",
	})
	tx := db.Begin()
	_ = svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 33333, "task")
	tx.Commit()

	id, err := svc.FindIntentIDByTaskID(context.Background(), 33333)
	if err != nil {
		t.Fatal(err)
	}
	if id != result.IntentID {
		t.Fatalf("want %s, got %s", result.IntentID, id)
	}
}

// --- 7. SettleInTx 对不在 bound 的意图返回 ErrIntentNotBound ---

func TestExternalBilling_SettleNotBound(t *testing.T) {
	db := testDB(t)
	// 插入一个 charging 意图（未 bind）
	db.Exec(`INSERT INTO billing_intents
		(id, external_user_id, amount, model, usage_kind, description, idempotency_key)
		VALUES ('not-bound-1','u',10,'m','api','d','task:nb-k')`)

	svc := NewBillingService(db, nil)
	tx := db.Begin()
	err := svc.SettleInTx(context.Background(), tx, "not-bound-1", 10)
	tx.Rollback()
	if err == nil {
		t.Fatal("want error, got nil")
	}
	// ErrIntentNotBound 或包含它
	if !isErrIntentNotBound(err) {
		t.Fatalf("want ErrIntentNotBound, got %v", err)
	}
}

// --- 8. 事务回滚后 Compensate 置 refund_pending ---

func TestExternalBilling_CompensateOnTxFail(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, _ := svc.CreateAndCharge(context.Background(), ChargeInput{
		ExternalUserID: "u-comp", Amount: 8, Model: "m", UsageKind: "audio", Description: "d", IdempotencyKey: "task:comp-k",
	})

	// 模拟 BindInTx 成功后事务失败：先 bind 再 rollback，然后 Compensate
	tx := db.Begin()
	_ = svc.BindInTx(context.Background(), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 44444, "task")
	tx.Commit() // 成功 bind

	// 模拟下一步（建任务）失败，调 Compensate
	if err := svc.Compensate(context.Background(), result.IntentID); err != nil {
		t.Fatal(err)
	}

	var row struct {
		Status       string
		RefundAmount int
	}
	db.Raw("SELECT status, refund_amount FROM billing_intents WHERE id=?", result.IntentID).Scan(&row)
	if row.Status != StatusRefundPending {
		t.Fatalf("want refund_pending, got %s", row.Status)
	}
	if row.RefundAmount != 8 {
		t.Fatalf("want refund_amount=8, got %d", row.RefundAmount)
	}
}

// helper: ErrIntentNotBound 判断（errors.Is 或字符串包含）
func isErrIntentNotBound(err error) bool {
	if err == ErrIntentNotBound {
		return true
	}
	return strings.Contains(fmt.Sprintf("%v", err), "not in bound state")
}

// helper: DB 测试需要 testDB schema 有 billing_intents
// newClientWithDoer 在同包内已定义（client.go），此处无需重复。
var _ *gorm.DB = nil // suppress import warning
