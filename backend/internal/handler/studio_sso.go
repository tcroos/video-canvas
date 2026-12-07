package handler

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"video-canvas/internal/cache"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/pkg/utils"
)

type studioClaims struct {
	ID       string `json:"userId"`
	Name     string `json:"displayName"`
	Issuer   string `json:"iss"`
	Audience string `json:"aud"`
	Nonce    string `json:"nonce"`
	Issued   int64  `json:"iat"`
	Expires  int64  `json:"exp"`
}

func verifyStudioTicket(ticket, secret string, now int64) (studioClaims, bool) {
	return verifyStudioAudience(ticket, secret, now, "lianjing-studio")
}

func verifyStudioAudience(ticket, secret string, now int64, audience string) (studioClaims, bool) {
	var claims studioClaims
	payload, signature, ok := strings.Cut(ticket, ".")
	if !ok || len(ticket) > 4096 || len(secret) < 32 {
		return claims, false
	}
	sig, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil {
		return claims, false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(payload))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return claims, false
	}
	body, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil || json.Unmarshal(body, &claims) != nil {
		return claims, false
	}
	return claims, claims.ID != "" && len(claims.ID) <= 128 && len([]rune(claims.Name)) <= 64 && len(claims.Nonce) == 36 &&
		claims.Issuer == "rainmind-studio" && claims.Audience == audience && claims.Issued <= now+5 &&
		claims.Expires > now && claims.Expires-claims.Issued == 60
}

func NewStudioSSO(db *gorm.DB, nonces cache.RegisterCodeStore, secret, jwtSecret, issuer string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if len(secret) < 32 {
			c.Status(http.StatusNotFound)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8192)
		var input struct {
			Ticket string `json:"ticket"`
		}
		if c.ShouldBindJSON(&input) != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		claims, valid := verifyStudioTicket(input.Ticket, secret, time.Now().Unix())
		if !valid {
			c.Status(http.StatusUnauthorized)
			return
		}
		ctx := c.Request.Context()
		fresh, err := nonces.TryLock(ctx, "studio-sso:"+claims.Nonce, 70*time.Second)
		if err != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		if !fresh {
			c.Status(http.StatusUnauthorized)
			return
		}
		var user struct {
			ID           uint
			Username     string
			TokenVersion int
		}
		hash := sha256.Sum256([]byte(claims.ID))
		// IDs are the sole link. Never merge with local accounts by username or email.
		err = db.WithContext(ctx).Raw(`INSERT INTO users (username,password,nickname,email,role,status,external_user_id,created_at,updated_at)
		VALUES (?, 'sso-disabled', ?, '', 'user', 'active', ?, now(), now())
		ON CONFLICT (external_user_id) DO UPDATE SET nickname=EXCLUDED.nickname, updated_at=now()
		WHERE users.deleted_at IS NULL AND users.status='active' AND users.role='user'
		RETURNING id, username, token_version`, "rm_"+hex.EncodeToString(hash[:30]), claims.Name, claims.ID).Scan(&user).Error
		if err != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		if user.ID == 0 {
			c.Status(http.StatusForbidden)
			return
		}
		token, expiry, err := utils.GenerateTokenFor(user.ID, user.Username, user.TokenVersion, jwtSecret, issuer, 5*time.Minute)
		if err != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		c.Header("Cache-Control", "no-store")
		response.OK(c, gin.H{"token": token, "expire_at": expiry, "role": "user", "external_user_id": claims.ID})
	}
}
