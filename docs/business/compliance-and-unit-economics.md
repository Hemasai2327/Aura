# AURA Compliance & Unit Economics Reference

## 1. Separated 3-Line Revenue Model (No Mixed Gross/Net Numbers)

| Line | Product / Pricing | Store Fee & Tax Treatment | Target Role |
| :--- | :--- | :--- | :--- |
| **1. Cosmetic IAP & Pair Packs** | India: ₹29–149 (Pair Packs ₹149–249); US/UK/EU/AU: \$0.99–\$4.99 (Pair Packs \$3.99–\$5.99) | Enroll in **Apple Small Business Program (15%)** & **Google Play 15% first-\$1M tier**; subtract 18% GST (India) & gateway/refunds to report **net cosmetic revenue**. Use compliant web checkout where permitted. | Primary consumer monetization without paywalling core chat. |
| **2. Optional Plus MRR** | Hypothesis: ₹199/month (advanced bundles & personalization) | Reported separately from cosmetic IAP; never required for messaging, intent, clarify, or safety. | Upside after pair retention is proven. |
| **3. B2B Avatar SDK** | Licensed Rive + MediaPipe consent-based expression SDK (wellness, telehealth, edtech, gaming) | Contracted net license revenue; zero access to consumer private chat or emotion data. | Non-dilutive runway bridge if consumer monetization takes >12 months. |

## 2. Global Compliance & App Store Survival Checklist
- **Zero Biometric Storage (Illinois BIPA / GDPR / India DPDP):** Facial landmarks and 52 blendshape coefficients stay strictly ephemeral in RAM during active foreground sessions (`EphemeralExpressionSession` + `killCameraOnBackground()`). Never cache, log, or upload raw frames or landmarks.
- **EU AI Act Positioning:** Terms of Service and store listings explicitly state AURA is for **voluntary personal expression only** and is prohibited for workplace monitoring, HR screening, proctoring, or educational evaluation.
- **Account Deletion (Apple & Google Play):**
  - In-app deletion via `DELETE /v1/account` (`apps/mobile/app/(tabs)/profile.tsx` → `apps/api/src/privacy/privacy.controller.ts`).
  - Public web deletion URL at `apps/web-demo/delete-account.html`.
- **UGC Safety (Apple Guideline 1.2):** Connection-approval gating, immediate block + WebSocket eviction (`POST /v1/blocks/:blockedId`), and user-confirmed message-franking abuse reporting (`POST /v1/reports`).
- **18+ Pilot Gating:** `ageConfirmed18Plus` + `ConsentRecord` (`age_18_plus`) required at registration until COPPA/DPDP parental-consent workflows are legally reviewed.

