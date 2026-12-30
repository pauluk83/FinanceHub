# Privacy Policy

FinanceHub is a personal budgeting application. This policy explains what personal data it handles, why, where it is stored and how you can access or erase it.

Last updated: 20 December 2026 · Version 1.4

## 1. Who is responsible

FinanceHub is designed, built and operated by Zane Stanton, an individual based in England, United Kingdom, who is the data controller for the app. Contact for privacy and security matters: pauluk83+financehub@gmail.com, with the subject "Privacy request" for rights requests and "Security" for a suspected compromise. This policy covers the hosted web app, the Windows desktop app and any iOS build distributed by the owner.

## 2. What data is processed

- Account data: email address, display name if provided by Google, user ID, sign-in timestamps and session tokens handled by Supabase Auth. Passwords are hashed by Supabase and are never seen by FinanceHub.
- Budget data you enter: transactions, account and card details, balances, bills, income schedules, people and amounts owed, holiday notes, provider account names and numbers, changelog entries and month-end snapshots.
- Provider credentials: usernames and passwords you choose to save in the credential vault. They are encrypted in your browser with AES-256-GCM using a key derived from your passphrase (PBKDF2-SHA-256). The passphrase is not stored or transmitted.
- AI assistant (optional): your questions, a snapshot of your whole budget (settings, accounts, people, cards, bills, bill changes, transactions, PIP/UC and regular income, savings, debts, assets, spending caps, category targets, categories, expiries, holidays, month locks and provider records, plus safe-to-spend, 12-month forecast, dashboard and savings-plan figures; files attached to holidays are left out), merchant names, amounts and the account list when you use Guess with AI, the local money brief sent for a written summary, and the conversation history. The agent runs on camelRun and is reached through a function on the FinanceHub site. A signed-in account proves its Supabase session to that function; local and demo workspaces use a random device id that is not linked to your account. The camelRun tenant key is held only on the server and is never stored in the app, the budget, backups or sync.
- People sign-ins: a username, a salted password verifier and a statement snapshot. In a local workspace they are stored only in the browser where you create them. In a signed-in workspace they are stored in the Supabase cloud database so the person can sign in on their own device; the password itself is never stored or sent.
- Local workspace data: stored in this browser's local storage and never uploaded unless you choose account sync. Unfinished first-run setup answers and the last automatic AI money brief are kept in this browser's local storage on this device; finishing setup removes its draft, and the brief is replaced when the budget brief changes or after 12 hours.
- Starling personal feed (Windows only, optional): if you create a Starling personal access token, FinanceHub processes the token, the selected Starling account identifiers and the account/transaction data returned by Starling. The token is stored in the Windows encrypted local store, not in your budget, backups or cloud sync. Pending and reversed transactions are not offered; reviewed rows enter your budget only when you confirm them.

FinanceHub is not itself an account-information service provider and does not process card numbers or receive payment card data. The optional bank feed uses Starling's own personal API and runs on Windows and iPhone.

## 3. Why it is processed (lawful bases)

- To provide the app and sync your budget: performance of a contract (UK GDPR Article 6(1)(b)).
- To secure the service, prevent abuse and fix faults: legitimate interests (Article 6(1)(f)).
- To send sign-in, confirmation and password-reset emails: contract and, where required, consent.
- Optional provider credentials and People sign-ins: consent, given by choosing to create them.
- Optional Starling personal feed: consent, given by choosing to save a Starling token and fetch transactions. You can withdraw it by forgetting the token and revoking it in Starling.
- Optional AI assistant, automatic money brief and import guesses: performance of a contract for signed-in users who choose to use the feature, and legitimate interests in keeping it available and abuse-limited for local and demo workspaces. You can delete the workspace's saved conversation at any time in Settings → AI, and the cached brief is removed when site data is cleared.

FinanceHub does not sell personal data, does not use it for advertising and does not build profiles for marketing.

## 4. Financial data

Budget data is sensitive in practice even where it is not a special category. It is used only to calculate and display your budget, produce statements and backups, and sync between your devices. Starling and Open Banking account and transaction data is read only when you request it and is used only for the review/import you ask for. It is not shared with lenders, advertisers or credit reference agencies. Demo mode uses synthetic data and its budget is never uploaded to FinanceHub; if you use the AI assistant or Guess with AI in demo or local mode, only the question, budget snapshot and merchant labels described above go to camelRun for that request.

## 5. Storage, processors and transfers

- Supabase hosts authentication and the cloud database. Budget documents are stored per user and protected by row-level security.
- Cloudflare Pages serves the web build and runs the FinanceHub function that forwards AI requests to camelRun.
- camelRun hosts the optional AI agent. It receives the question, the budget snapshot of your whole budget, merchant names, amounts and account list for import guesses, and the workspace's conversation history, and returns the assistant's reply. It also receives the budget snapshot and local money brief for the automatic summary when you open the assistant; that call is a one-off run and is not saved as a conversation. The conversation is kept in a separate agent per workspace until you choose Settings → AI → Clear conversation, which deletes that agent.
- Google may process sign-in if you choose "Continue with Google".
- Desktop data is stored in the app's local storage on your computer; local mode never leaves the device except when you choose to use the AI assistant or Guess with AI, which send only the data described above to camelRun.
- Starling processes the personal access token and returns account/transaction data when you use the optional desktop feed. FinanceHub stores the token only in the Windows encrypted local store; it is not sent to Supabase or the hosted web app.

These providers may process data outside the UK or EEA under their standard contractual clauses. The owner chooses providers with appropriate safeguards but cannot control their internal operations.

## 6. Security

- All network traffic uses HTTPS.
- Cloud rows are protected by row-level security and per-user policies.
- Provider credentials are encrypted client-side; the vault ciphertext is useless without your passphrase.
- People sign-ins store only a password verifier (a salted hash of a browser-derived proof) and a statement snapshot, never the password itself.
- Backups you export are plain JSON and are your responsibility.
- The optional Starling token is held in Windows DPAPI-backed secure storage and is never placed in the budget, backups or cloud sync. Anyone who can use your Windows profile may be able to use the token; keep the device locked and revoke the token in Starling if it is compromised.
- The camelRun tenant key is stored only as an encrypted server secret and is never placed in the app, a build, the budget, backups or cloud sync. Account AI requests require a valid Supabase session; AI requests are rate-limited and chat runs have a per-run spending cap.

No system is completely secure. Report a suspected compromise immediately.

## 7. Retention

Budget data is kept until you delete the workspace or ask for erasure. Month-end snapshots and changelog history are part of the budget. Sign-in sessions expire under Supabase policy. Provider vault data remains until you delete the vault or the workspace. Local-only data remains until you clear it or your browser storage is removed. The Starling token remains until you forget it in FinanceHub or remove the app data; revoke it separately in Starling. AI assistant conversation history remains on camelRun in the workspace's agent until you clear the conversation in Settings → AI (which deletes the agent) or the camelRun tenant is deleted; import guesses and automatic money briefs are one-off and are not kept as a conversation. An unfinished first-run setup draft stays on this device until setup is finished or site data is cleared; a cached automatic brief stays on this device until the brief changes, 12 hours pass or site data is cleared. Server logs are retained by the providers under their own policies.

## 8. Your rights and how to use them

You have the right to access, correct, erase, restrict or object to processing, and to data portability.

- Access and portability: Settings → Data & backups → Export full backup (JSON) and Export transactions (CSV).
- Correction: edit any record in the app; the changelog records the change.
- Erasure: Settings → Data & backups → Reset to imported workbook removes the current budget; use "Delete vault" to remove stored provider logins; clear this site's data in your browser to remove local-only data. For account data and cloud backups, send an erasure request from the account email and the owner will delete the cloud document and auth record within 30 days, except records required by law.
- Consent withdrawal: delete the vault or People sign-ins, forget the Starling token, clear the AI conversation in Settings → AI, or stop using the optional feature.
- Complaints: email pauluk83+financehub@gmail.com first so the issue can be fixed, and you may also complain to the UK Information Commissioner's Office (ico.org.uk).

Requests are answered within one month. Identity may need to be verified from the account email.

## 9. Children

FinanceHub is not intended for anyone under 18. Do not create an account for a child.

## 10. Cookies and local storage

FinanceHub uses local storage for the session, workspace choice, budget cache, unfinished first-run setup answers and the cached automatic money brief. It does not use advertising cookies or third-party trackers. Clearing site data removes local workspace data and both device-local setup and brief records.

## 11. Changes

This policy may be updated when the app changes. The version and date at the top will change, and material changes will be announced in the app or by email where appropriate.

## 12. Contact

Zane Stanton, owner and data controller. Email pauluk83+financehub@gmail.com with the subject "Privacy request"; security reports go to the same address.
