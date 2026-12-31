# TrueDiet Phase 2K-N owner and legal decision list

No decision below was made by this audit.

## Owner decisions

1. Select Stripe or RevenueCat for the $9 monthly, $45 six-month and $80 twelve-month offers.
2. Confirm whether Nutrition Facts camera/barcode scanning is in scope; the current app has only educational label reading.
3. Supply approved Maureen biography, credentials, package descriptions, recipes, nutrition facts, allergens, webinars, podcasts, support destination and service terms.
4. Approve Cal.com event IDs, booking policy, cancellation/reschedule policy and webhook operator.
5. Supply Google OAuth project details, callback URI and native deep-link scheme.
6. Approve email sender/domain and mail-delivery support process.
7. Decide whether admin functionality is required in this product scope.

## Maureen/dietitian decisions

1. Review all 61 clinical/nutrition claims in `TRUE_DIET_CLINICAL_CLAIM_REVIEW.md`.
2. Provide references, qualifiers, approval state, reviewer notes and approval date for each claim.
3. Approve the scope wording separating general education from individualized clinical care.
4. Approve recipes, allergens, nutrition calculations and telehealth descriptions.

## Privacy/legal decisions

1. Define retention and deletion rules without making an unconditional permanent-retention promise.
2. Decide treatment of backups, legal holds, accounting records, clinical records, provider logs and OAuth/Cal.com records.
3. Decide whether local AsyncStorage caches must be exported, cleared on sign-out, or cleared only during explicit account deletion.
4. Approve the account export format and the non-secret push-registration metadata included in it.
5. Confirm required privacy disclosures for PostgreSQL hosting, Expo Push, Google, Cal.com, email provider and model/CDN assets.
6. Confirm jurisdiction, cross-border transfer, deletion-request and support obligations.

## Operator decisions

1. Verify the Cloudflare R2 `truediet/production` backup path, encryption, access controls, 180-day target and monitoring.
2. Define and rehearse RPO/RTO on a disposable restore target.
3. Configure production secrets only after owner approval and record a rollback-safe release procedure.
