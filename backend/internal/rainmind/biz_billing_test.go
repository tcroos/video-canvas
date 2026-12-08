package rainmind

// drama / marketing / agent 三条链路的外部计费关键路径测试（需要 TEST_DATABASE_DSN）。
// 与 task_billing_test.go 同样直接操作 billing_intents 表 + fakeRainMind 模拟，
// 验证 BindInTx / SettleInTx / FindIntentIDByBizID 在不同 biz_type 下的行为。

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
)

// --- drama_job：扣费绑定 + 成功部分结算退差 ---

func TestDramaJobExternalBilling_BindAndSettle(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, err := svc.CreateAndCharge(ctx(t), ChargeInput{
		ExternalUserID: "u-drama", Amount: 20, Model: "m", UsageKind: "text", Description: "短剧:breakdown", IdempotencyKey: "drama:job:test1",
	})
	if err != nil {
		t.Fatal(err)
	}

	// BindInTx（drama_job / jobID=777）
	tx := db.Begin()
	if err := svc.BindInTx(ctx(t), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 777, "drama_job"); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	tx.Commit()

	// 实际消耗 12，退 8
	tx2 := db.Begin()
	if err := svc.SettleInTx(ctx(t), tx2, result.IntentID, 12); err != nil {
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
	if row.Status != StatusRefundPending || row.Charged != 12 || row.RefundAmount != 8 {
		t.Fatalf("got %+v, want refund_pending/12/8", row)
	}
}

// --- drama_job：失败全额退 ---

func TestDramaJobExternalBilling_FailFullRefund(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, _ := svc.CreateAndCharge(ctx(t), ChargeInput{
		ExternalUserID: "u-drama2", Amount: 15, Model: "m", UsageKind: "text", Description: "短剧:scripts", IdempotencyKey: "drama:job:test2",
	})
	tx := db.Begin()
	_ = svc.BindInTx(ctx(t), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 778, "drama_job")
	tx.Commit()

	// 失败：cost=0 全退
	tx2 := db.Begin()
	_ = svc.SettleInTx(ctx(t), tx2, result.IntentID, 0)
	tx2.Commit()

	var row struct {
		Status       string
		Charged      int
		RefundAmount int
	}
	db.Raw("SELECT status, charged, refund_amount FROM billing_intents WHERE id=?", result.IntentID).Scan(&row)
	if row.Status != StatusRefundPending || row.Charged != 0 || row.RefundAmount != 15 {
		t.Fatalf("got %+v, want refund_pending/0/15", row)
	}
}

// --- mkt_round：绑定 + 取消全退 ---

func TestMktRoundExternalBilling_CancelFullRefund(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, _ := svc.CreateAndCharge(ctx(t), ChargeInput{
		ExternalUserID: "u-mkt", Amount: 25, Model: "marketing", UsageKind: "text", Description: "营销写脚本", IdempotencyKey: "mkt:round:test1",
	})
	tx := db.Begin()
	if err := svc.BindInTx(ctx(t), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 555, "mkt_round"); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	tx.Commit()

	// CancelRound：settleExternalMktRound(ctx, tx, r.ID, 0) → 全退
	tx2 := db.Begin()
	_ = svc.SettleInTx(ctx(t), tx2, result.IntentID, 0)
	tx2.Commit()

	var status string
	db.Raw("SELECT status FROM billing_intents WHERE id=?", result.IntentID).Scan(&status)
	if status != StatusRefundPending {
		t.Fatalf("want refund_pending, got %s", status)
	}

	// FindIntentIDByBizID 按 mkt_round / 555 找到
	id, err := svc.FindIntentIDByBizID(ctx(t), "mkt_round", 555)
	if err != nil || id != result.IntentID {
		t.Fatalf("FindIntentIDByBizID got %q err %v, want %q", id, err, result.IntentID)
	}
}

// --- mkt_round：成功部分结算 ---

func TestMktRoundExternalBilling_PartialSettle(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	result, _ := svc.CreateAndCharge(ctx(t), ChargeInput{
		ExternalUserID: "u-mkt2", Amount: 30, Model: "marketing", UsageKind: "text", Description: "营销写脚本", IdempotencyKey: "mkt:round:test2",
	})
	tx := db.Begin()
	_ = svc.BindInTx(ctx(t), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 556, "mkt_round")
	tx.Commit()

	// 成功：实际消耗 18，退 12
	tx2 := db.Begin()
	_ = svc.SettleInTx(ctx(t), tx2, result.IntentID, 18)
	tx2.Commit()

	var row struct {
		Status       string
		Charged      int
		RefundAmount int
	}
	db.Raw("SELECT status, charged, refund_amount FROM billing_intents WHERE id=?", result.IntentID).Scan(&row)
	if row.Status != StatusRefundPending || row.Charged != 18 || row.RefundAmount != 12 {
		t.Fatalf("got %+v, want refund_pending/18/12", row)
	}
}

// --- agent_call：绑定 + 按实际用量结算退差 ---

func TestAgentCallExternalBilling_BindAndSettle(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	// Begin：保守估计扣款 5
	result, err := svc.CreateAndCharge(ctx(t), ChargeInput{
		ExternalUserID: "u-agent", Amount: 5, Model: "m", UsageKind: "api", Description: "Agent 对话", IdempotencyKey: "agent:call:999",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Begin 里的微事务：BindInTx（agent_call / callID=999）
	tx := db.Begin()
	if err := svc.BindInTx(ctx(t), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 999, "agent_call"); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	tx.Commit()

	// Settle：实际用量 3，退 2
	tx2 := db.Begin()
	if err := svc.SettleInTx(ctx(t), tx2, result.IntentID, 3); err != nil {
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
	if row.Status != StatusRefundPending || row.Charged != 3 || row.RefundAmount != 2 {
		t.Fatalf("got %+v, want refund_pending/3/2", row)
	}
}

// --- agent_call：402 拦截 ---

func TestAgentCallExternalBilling_402(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{chargeStatus: 402}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	_, err := svc.CreateAndCharge(ctx(t), ChargeInput{
		ExternalUserID: "u-agent-402", Amount: 5, Model: "m", UsageKind: "api", Description: "Agent 对话", IdempotencyKey: "agent:call:998",
	})
	if !IsQuotaExceeded(err) {
		t.Fatalf("want 402, got %v", err)
	}
	var status string
	db.Raw("SELECT status FROM billing_intents WHERE idempotency_key='agent:call:998'").Scan(&status)
	if status != StatusFailed {
		t.Fatalf("want failed, got %s", status)
	}
}

// --- biz_type 区分：同 task_id 不同 biz_type 不串 ---

func TestBizTypeIsolation(t *testing.T) {
	db := testDB(t)
	f := &fakeRainMind{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	svc := NewBillingService(db, newClientWithDoer(srv.URL, strings.Repeat("s", 32), srv.Client()))

	// 两个意图都绑到 bizID=888，但 biz_type 不同
	for i, bizType := range []string{"task", "drama_job"} {
		result, err := svc.CreateAndCharge(ctx(t), ChargeInput{
			ExternalUserID: "u-iso", Amount: 10, Model: "m", UsageKind: "text", Description: "d", IdempotencyKey: "iso:888:" + bizType,
		})
		if err != nil {
			t.Fatal(err)
		}
		tx := db.Begin()
		if err := svc.BindInTx(ctx(t), tx, result.IntentID, result.ChargeID, result.ChargedAmount, 888, bizType); err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		tx.Commit()
		_ = i
	}

	// 按 task 找到的不是 drama_job 的
	id, err := svc.FindIntentIDByBizID(ctx(t), "task", 888)
	if err != nil {
		t.Fatal(err)
	}
	var bizType string
	db.Raw("SELECT biz_type FROM billing_intents WHERE id=?", id).Scan(&bizType)
	if bizType != "task" {
		t.Fatalf("want task, got %s", bizType)
	}

	// 按 drama_job 找到的不是 task 的
	id2, err := svc.FindIntentIDByBizID(ctx(t), "drama_job", 888)
	if err != nil {
		t.Fatal(err)
	}
	if id2 == id {
		t.Fatal("drama_job intent should differ from task intent")
	}
}

// ctx(t) 是 ctx 的 helper（命名避免与 testDB 的 ctx 重复）。
func ctx(t *testing.T) context.Context {
	t.Helper()
	return context.Background()
}
