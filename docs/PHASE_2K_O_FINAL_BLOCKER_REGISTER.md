# TrueDiet Phase 2K-O final blocker register

| ID | Area | Severity | Blocker | Required decision/evidence |
|---|---|---:|---|---|
| BLK-O-01 | Nutrition scanner | High | Camera/barcode/OCR implementation does not exist. | Approve provider, fields, privacy and cost contract |
| BLK-O-02 | Admin | High | No admin UI/API/RBAC implementation found. | Approve roles, MFA, audit and workflows |
| BLK-O-03 | Clinical content | High | 61 claims remain pending; no clinical approvals/references recorded. | Maureen/dietitian review and owner publication approval |
| BLK-O-04 | Privacy | High | Retention, provider deletion, backup deletion and local-cache policy are incomplete. | Privacy/legal decisions and documented exceptions |
| BLK-O-05 | Backups | High | Encrypted automated backup and restore evidence is absent. | Operator runbook plus disposable restore drill |
| BLK-O-06 | Payments | High | No approved subscription provider, receipt validation or webhook contract. | Owner/finance/legal provider decision |
| BLK-O-07 | Email/OAuth | Medium | SMTP/Resend and Google credentials/redirects are not verified in isolated current-source QA. | Mail sink and OAuth sandbox run |
| BLK-O-08 | Telehealth | High | No approved Cal.com sandbox booking/confirmation/cancellation evidence. | Cal operator sandbox and service policy |
| BLK-O-09 | Media/support | Medium | Podcast/class assets and support operating destination are unverified. | Owner/content/operator data |
| BLK-O-10 | Device QA | Medium | No device/simulator work is authorized in this phase. | Separate approved QA session |
| BLK-O-11 | Account deletion | High | Existing cascade deletes app data; verification/provider/backups handling is not explicit. | Owner/privacy/legal policy decision before launch |

These blockers mean the product is not certified production-ready. This phase adds specifications and evidence boundaries; it does not authorize deployment or store builds.
