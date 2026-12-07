package handler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func TestStudioTicketValidation(t *testing.T) {
	secret := strings.Repeat("x", 32)
	claims := studioClaims{ID: "alice", Issuer: "rainmind-studio", Audience: "lianjing-studio", Nonce: "b34e78d9-1a74-4277-a0d6-41383409c970", Issued: 100, Expires: 160}
	body, err := json.Marshal(claims)
	if err != nil {
		t.Fatal(err)
	}
	payload := base64.RawURLEncoding.EncodeToString(body)
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(payload))
	ticket := payload + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if verified, ok := verifyStudioTicket(ticket, secret, 100); !ok || verified.ID != "alice" {
		t.Fatal("valid ticket rejected")
	}
	if _, ok := verifyStudioTicket(ticket, secret, 160); ok {
		t.Fatal("expired ticket accepted")
	}
	if _, ok := verifyStudioTicket(ticket, strings.Repeat("z", 32), 100); ok {
		t.Fatal("wrong key accepted")
	}
	if _, ok := verifyStudioTicket(ticket, secret, 94); ok {
		t.Fatal("future ticket accepted")
	}
}
