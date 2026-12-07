package handler

import (
	"net"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"video-canvas/internal/cache"
	"video-canvas/internal/model"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/pkg/utils"
)

func NewStudioAdminSSO(db *gorm.DB, nonces cache.RegisterCodeStore, secret, subject, username, jwtSecret, issuer string) gin.HandlerFunc {
	return func(c *gin.Context) {
		host, _, _ := net.SplitHostPort(c.Request.RemoteAddr)
		if len(secret) < 32 || subject == "" || username == "" || !net.ParseIP(host).IsLoopback() {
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
		claims, ok := verifyStudioAudience(input.Ticket, secret, time.Now().Unix(), "lianjing-admin")
		if !ok || claims.ID != subject {
			c.Status(http.StatusUnauthorized)
			return
		}
		ctx := c.Request.Context()
		fresh, err := nonces.TryLock(ctx, "studio-admin-sso:"+claims.Nonce, 70*time.Second)
		if err != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		if !fresh {
			c.Status(http.StatusUnauthorized)
			return
		}
		var user model.User
		result := db.WithContext(ctx).Where("username = ? AND external_user_id IS NULL AND status = ? AND role IN ?", username, "active", []string{model.RoleAdmin, model.RoleSuperAdmin}).Limit(1).Find(&user)
		if result.Error != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		if user.ID == 0 {
			c.Status(http.StatusForbidden)
			return
		}
		token, expiry, err := utils.GenerateTokenFor(uint(user.ID), user.Username, user.TokenVersion, jwtSecret, issuer, 15*time.Minute)
		if err != nil {
			c.Status(http.StatusServiceUnavailable)
			return
		}
		c.Header("Cache-Control", "no-store")
		response.OK(c, model.LoginView{Token: token, ExpireAt: expiry, Role: user.Role})
	}
}
