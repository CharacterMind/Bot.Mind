# Bot.Mind mobile alpha

This independent mobile prototype lives in the mobile-alpha folder and does not replace the legacy Bot.Mind code.

Run locally with Node 22 or newer:

```
npm ci
npm start
```

Render: Node web service, root directory mobile-alpha, build npm ci, start npm start, health check /healthz. Configure these environment variables in Render's environment settings (never commit secrets):

- GOOGLE_CLIENT_ID: the Google OAuth Web Application client ID
- GOOGLE_CLIENT_SECRET: its secret
- SESSION_SECRET: a cryptographically random value of at least 32 characters
- PUBLIC_BASE_URL: optional canonical HTTPS origin; defaults to RENDER_EXTERNAL_URL

The Google Web Application client must authorize the exact Render origin followed by /auth/google/callback as its redirect URI. Scopes: openid, email, profile. During development, configure the intended test audience in Google Cloud. Guest mode remains available at /demo.

Authentication uses a server-side authorization-code exchange with state, PKCE, nonce, verified Google JWT claims, and HttpOnly signed session cookies. Google tokens are not persisted. User data currently remains local to each browser, in a storage namespace per authenticated Google identity. No database or cloud synchronization is implemented. The AI backend and image generation remain prototypes.

If you created local characters on another origin, export your data there before switching hosts.
