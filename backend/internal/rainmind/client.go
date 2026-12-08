package rainmind

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"video-canvas/internal/pkg/outbound"
)

// httpDoer 允许在测试中注入假客户端，同时让 Client 结构体字段不声明为 *http.Client
// （架构规则要求通过 outbound.Client 包一层，不直接构造 http.Client，见 E9/E10）。
type httpDoer interface {
	Do(*http.Request) (*http.Response, error)
}

// Client 是 RainMind 内网计费接口的 HTTP 客户端。
// 所有金额字段使用 float64（RainMind 侧积分原值，精度 0.01）；
// 调用方负责 float64↔int 转换（向下取整 / 直接传 float64(intVal)）。
type Client struct {
	baseURL string
	secret  string
	http    httpDoer
}

// NewClient 创建 RainMind 计费客户端。baseURL 形如 "http://rainmind:3000"，不带末尾斜杠。
func NewClient(baseURL, secret string) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		secret:  secret,
		// outbound.Client 包一层：记录每次外部调用（app.log ext.call 事件）
		http: outbound.Client("rainmind.billing", &http.Client{Timeout: 10 * time.Second}),
	}
}

// newClientWithDoer 仅供测试使用，注入自定义 httpDoer（如 httptest.Server 的客户端）。
func newClientWithDoer(baseURL, secret string, doer httpDoer) *Client {
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), secret: secret, http: doer}
}

// --- 错误类型 ---

// ErrHTTP 是 RainMind 返回非 2xx 时的具名错误。
type ErrHTTP struct {
	StatusCode int
	Message    string
}

func (e *ErrHTTP) Error() string {
	return fmt.Sprintf("rainmind: HTTP %d: %s", e.StatusCode, e.Message)
}

func isStatus(err error, code int) bool {
	var e *ErrHTTP
	if err == nil {
		return false
	}
	if !asErrHTTP(err, &e) {
		return false
	}
	return e.StatusCode == code
}

func asErrHTTP(err error, out **ErrHTTP) bool {
	var e *ErrHTTP
	if errors.As(err, &e) {
		*out = e
		return true
	}
	return false
}

// IsNotFound 报告 err 是否为 RainMind 404。
func IsNotFound(err error) bool { return isStatus(err, http.StatusNotFound) }

// IsConflict 报告 err 是否为 RainMind 409。
func IsConflict(err error) bool { return isStatus(err, http.StatusConflict) }

// IsQuotaExceeded 报告 err 是否为 RainMind 402。
func IsQuotaExceeded(err error) bool { return isStatus(err, http.StatusPaymentRequired) }

// IsBadRequest 报告 err 是否为 RainMind 400。
func IsBadRequest(err error) bool { return isStatus(err, http.StatusBadRequest) }

// IsUnauthorized 报告 err 是否为 RainMind 401。
func IsUnauthorized(err error) bool { return isStatus(err, http.StatusUnauthorized) }

// IsDefinitiveFailure 报告错误是否为确定性失败（400/401/402/404），不应重试。
func IsDefinitiveFailure(err error) bool {
	var e *ErrHTTP
	if !asErrHTTP(err, &e) {
		return false
	}
	switch e.StatusCode {
	case 400, 401, 402, 404:
		return true
	}
	return false
}

// --- Balance ---

// BalanceResp 是 GET /api/internal/billing/balance 的响应。
// balance / permanentBalance / dailyBalance 均为积分原值（float64，精度 0.01）。
type BalanceResp struct {
	UserID           string  `json:"userId"`
	Balance          float64 `json:"balance"`
	PermanentBalance float64 `json:"permanentBalance"`
	DailyBalance     float64 `json:"dailyBalance"`
	DailyExpiresAt   string  `json:"dailyExpiresAt"`
}

// GetBalance 查询用户积分余额。
func (c *Client) GetBalance(ctx context.Context, userID string) (*BalanceResp, error) {
	u, err := url.Parse(c.baseURL + "/api/internal/billing/balance")
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("userId", userID)
	u.RawQuery = q.Encode()

	var resp BalanceResp
	if err := c.do(ctx, http.MethodGet, u.String(), nil, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// --- Charge ---

// ChargeReq 是 POST /api/internal/billing/charge 的请求体（驼峰 JSON）。
type ChargeReq struct {
	UserID         string  `json:"userId"`
	Amount         float64 `json:"amount"`
	Model          string  `json:"model"`
	UsageKind      string  `json:"usageKind"`
	Description    string  `json:"description"`
	IdempotencyKey string  `json:"idempotencyKey"`
}

// ChargeResp 是 POST /api/internal/billing/charge 的响应体。
type ChargeResp struct {
	UserID           string  `json:"userId"`
	RecordID         string  `json:"recordId"`
	ChargedAmount    float64 `json:"chargedAmount"`
	PermanentCharged float64 `json:"permanentCharged"`
	DailyCharged     float64 `json:"dailyCharged"`
	Balance          float64 `json:"balance"`
}

// Charge 扣除用户积分。严禁在 PG 事务内调用。
func (c *Client) Charge(ctx context.Context, req ChargeReq) (*ChargeResp, error) {
	var resp ChargeResp
	if err := c.do(ctx, http.MethodPost, c.baseURL+"/api/internal/billing/charge", req, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// --- Refund ---

// RefundReq 是 POST /api/internal/billing/refund 的请求体（驼峰 JSON）。
type RefundReq struct {
	UserID               string  `json:"userId"`
	Amount               float64 `json:"amount"`
	Model                string  `json:"model"`
	UsageKind            string  `json:"usageKind"`
	Description          string  `json:"description"`
	IdempotencyKey       string  `json:"idempotencyKey"`
	SourceIdempotencyKey string  `json:"sourceIdempotencyKey"`
}

// RefundResp 是 POST /api/internal/billing/refund 的响应体。
type RefundResp struct {
	RequestedAmount    float64 `json:"requestedAmount"`
	RefundedAmount     float64 `json:"refundedAmount"`
	PermanentRefunded  float64 `json:"permanentRefunded"`
	DailyRefunded      float64 `json:"dailyRefunded"`
	ExpiredDailyAmount float64 `json:"expiredDailyAmount"`
	RecordID           string  `json:"recordId"`
}

// Refund 退还用户积分。严禁在 PG 事务内调用。
func (c *Client) Refund(ctx context.Context, req RefundReq) (*RefundResp, error) {
	var resp RefundResp
	if err := c.do(ctx, http.MethodPost, c.baseURL+"/api/internal/billing/refund", req, &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}

// --- internal helpers ---

func (c *Client) do(ctx context.Context, method, rawURL string, body, out any) error {
	var bodyReader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("rainmind: marshal request: %w", err)
		}
		bodyReader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, rawURL, bodyReader)
	if err != nil {
		return fmt.Errorf("rainmind: build request: %w", err)
	}
	req.Header.Set("x-internal-billing-secret", c.secret)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("rainmind: request: %w", err)
	}
	defer res.Body.Close()

	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		msg := extractErrorMessage(raw)
		return &ErrHTTP{StatusCode: res.StatusCode, Message: msg}
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("rainmind: decode response: %w", err)
		}
	}
	return nil
}

func extractErrorMessage(body []byte) string {
	var v struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(body, &v) == nil && v.Error != "" {
		return v.Error
	}
	msg := strings.TrimSpace(string(body))
	if len(msg) > 200 {
		msg = msg[:200]
	}
	return msg
}
