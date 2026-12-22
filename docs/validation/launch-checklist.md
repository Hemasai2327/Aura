# AURA Demand Validation Launch Checklist

## 1. Create & Test the 19-Question Google Form
1. Open [Google Apps Script](https://script.google.com) and create a new project.
2. Paste [scripts/create-aura-survey.gs](../../scripts/create-aura-survey.gs) into `Code.gs`.
3. Run `createAURASurvey()` and authorize Forms + Sheets permissions.
4. Copy the **Respondent URL** from the execution log and test it in an **incognito window** (verify Q1 `"No (end)"` exits cleanly and `"Yes (continue)"` proceeds to Q2–Q19).
5. Keep the Edit URL and linked Google Sheet private.

## 2. Deploy the Zero-Install Web Demo (`apps/web-demo`)
`apps/web-demo` is pure static HTML/JS with zero build step (`index.html` + `delete-account.html`).
- **Cloudflare Pages / Vercel / GitHub Pages:** Set root/output directory to `apps/web-demo` and deploy.
- **Google Play external deletion URL:** Point to `https://<your-domain>/delete-account.html`.

## 3. Validation Decision Gates (Blueprint §11, Figure 5)
Collect **30–50 adult interviews** + **100+ independent survey responses** (avoid friends-only bias):
- **Recurring tone confusion:** ≥ 50%
- **Very/extremely useful:** ≥ 60%
- **Likely to install + invite one contact:** ≥ 40%
- **Beta test interest:** ≥ 30%

## 4. Pre-Release Safety & Reproducible Baseline Gate
- Run `pnpm run lint && pnpm run typecheck && pnpm run build && pnpm test && pnpm run test:mobile && pnpm run security:check`.
- Verify `NODE_ENV=production` fails closed if `AURA_ALPHA_CRYPTO_MODE` is set, `AURA_ALLOW_DEV_AUTH=true`, `AURA_AUTH_MODE !== "jwt-verified"`, or `AURA_DEMO_MODE=true` is paired with a live API URL.
- Confirm `apps/web-demo` remains 100% static/offline with zero live API calls.


