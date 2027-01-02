/**
 * The complete in-app user guide. One entry per sidebar section, plus the
 * basics that apply everywhere. `tests/guide.test.ts` checks that every
 * sidebar item has an entry here.
 */

export interface GuideEntry {
  id: string;
  group: 'Basics' | 'Overview' | 'Ledger' | 'Providers' | 'Tools';
  title: string;
  summary: string;
  steps: string[];
  notes?: string[];
}

export const GUIDE_BASICS: GuideEntry[] = [
  {
    id: 'workspaces',
    group: 'Basics',
    title: 'Workspaces: account, local and sample',
    summary: 'A workspace is one budget document. It can sync through your account, stay on this device, or be a synthetic demo.',
    steps: [
      'Choose Account · browser sync at onboarding to store the budget in your account and sync it between devices. Sign-in is required, and the browser keeps a cache so a brief disconnect does not stop you working.',
      'Choose Local · this device to keep everything on this computer. Nothing is uploaded; use Exit in the sidebar to leave the local workspace.',
      'Explore a sample budget opens a synthetic demo with invented figures. It lives only in the current tab and never touches an account or sync.',
      'People sign-ins are separate: #people opens a read-only statement for one People account. In a signed-in workspace the person can sign in on their own device; in a local workspace the sign-in lives only in this browser.',
    ],
    notes: [
      'The sidebar footer shows the workspace type and whether changes are saved or synced.',
      'Demo figures are not real. Never use the sample budget to plan actual money.',
    ],
  },
  {
    id: 'saving',
    group: 'Basics',
    title: 'How saving, recalculating and month locks work',
    summary: 'Every edit changes one budget document; the engine recalculates open months from it, while locked months stay frozen.',
    steps: [
      'Edits save automatically. The status dot in the sidebar footer shows Saving, Saved, Synced, or a warning when local storage or sync fails.',
      'Open months recalculate from accounts, income, bills, transactions and provider ledgers. The month selector at the top changes the view, not the data.',
      'Provider ledger rows can be moved with the up/down buttons. Balances recalculate from the same carry-forward; typing a balance anchors that row and later entries, while clearing it returns the row to automatic. Total paid works the same way, so a fresh savings plan starts its own total; contract totals stay calculated. Sort automatically restores date or month order.',
      'Locked months are saved close snapshots. They reject new rows and recalculated totals; unlock one from Dashboard → Month end only when the close is genuinely wrong.',
      'The As-of date in Settings decides which payments count as due. The Balance anchor date calibrates cumulative balances and should not be changed casually.',
    ],
    notes: [
      'Account workspaces keep a local outbox and a pull cursor. Sync now forces an immediate pull and push.',
      'Export a JSON backup from Settings → Data & backups before large changes.',
    ],
  },
  {
    id: 'navigation',
    group: 'Basics',
    title: 'Finding your way around',
    summary: 'The sidebar groups the app into Overview, Ledger, Providers and Tools; every entry explains itself on hover.',
    steps: [
      'Hover or focus a sidebar entry to read a one-line description. Hover a group title to see what the group is for.',
      'Open Settings → Menu layout to hide sidebar items or move them between Overview, Ledger, Providers and Tools. Every item can be hidden except Settings, which stays visible under Tools so the layout screen is always reachable.',
      'Press Ctrl+K and type to jump to any visible section. Press [ or ] to step through months.',
      'The topbar shows the current section, the selected month, whether it is Locked or Open, the theme and account controls, and a Feedback button available on every screen.',
    ],
    notes: [
      'Hidden sections also leave the Ctrl+K palette, but their data is untouched.',
      'The complete guide (this page) is always available from Tools → Guides.',
    ],
  },
];

export const USER_GUIDE: GuideEntry[] = [
  {
    id: 'dashboard',
    group: 'Overview',
    title: 'Dashboard',
    summary: 'The year-to-date position for the selected month, with a money brief, balances, month cards and the model checks.',
    steps: [
      'Read the Money brief card first: it shows safe to spend, the next bill and any forecast warning. Open the assistant for the same brief with suggested questions and a written summary.',
      'Read income, expenses, net and owed for the target year at the top of the page.',
      'Compare account, card and People balances with their statements, and review any model checks or differences.',
      'The card row under the figures shows this month’s bills, the next PIP and Universal Credit dates with their amounts, and how many days there are until the next holiday and where it is. Holidays themselves are listed on the Holidays page, not here.',
      'Use Year at a glance to pick a month, then open Month end from the same page when you are ready to close it.',
    ],
    notes: [
      'Clicking a month here changes the selected month across the whole app.',
      'Locked months show their saved close rather than a fresh calculation.',
      'Unread feedback appears as a notice at the top of Dashboard. Open it to read and clear the messages from the topbar Feedback inbox.',
    ],
  },
  {
    id: 'monthly',
    group: 'Overview',
    title: 'Monthly',
    summary: 'One month at a time: every income line, bill, provider charge and transfer, with the resulting balance.',
    steps: [
      'Choose the month from the topbar selector. A locked month is read-only and shows its saved close.',
      'Review each bill line, override and one-off change; edit open months in the section that owns the item.',
      'Check the opening and closing balances and confirm internal transfers appear as two linked legs.',
    ],
    notes: [
      'Internal transfers move money between your own accounts and are excluded from income and expenses.',
      'A missing bill usually means it is inactive, has not started yet, or is overridden by a dated change.',
    ],
  },
  {
    id: 'monthEnd',
    group: 'Overview',
    title: 'Month end',
    summary: 'Close a month: confirm the figures, record the balances and lock the snapshot.',
    steps: [
      'Run the Guided month-end check first: it walks through Data Health findings for the month — unmatched bills, gaps in imports and balance drift — and links to each screen.',
      'Reconcile every account, card and person first — the lock stores exactly what is on screen.',
      'Set the As-of date in Settings to the last day of the month, then open Dashboard → Month end.',
      'Review the close summary, add a note for anything unusual, and lock the month.',
      'Unlock only to correct a confirmed mistake, then reconcile again and relock.',
    ],
    notes: [
      'A lock belongs to a specific month and year, and every lock or unlock is recorded in Changelog.',
      'Locking does not repair an incomplete month; post missing rows before you close.',
    ],
  },
  {
    id: 'netWorth',
    group: 'Overview',
    title: 'Net worth',
    summary: 'Bank accounts, savings, manual assets, cards and debts in one total, with a trend built from recorded month locks.',
    steps: [
      'Read the headline total: bank accounts + savings + assets − cards − debts. Provider ledgers stay out because the bills already account for them.',
      'Add a manual asset with its type, full valuation and ownership share. A £300,000 home at 50% counts as £150,000.',
      'Use What counts to exclude an account, savings account or asset that would otherwise be counted twice. Excluded items are listed on the page, not deleted.',
      'Review the 12-month trend. The current month is live; earlier points come from month locks and are marked partial when that lock did not record savings, debts or assets.',
    ],
    notes: [
      'Valuations are manual. FinanceHub does not fetch live prices, holdings or performance.',
    ],
  },
  {
    id: 'calendar',
    group: 'Overview',
    title: 'Calendar and safe to spend',
    summary: 'A month grid of bills, income, debt payments, savings contributions and holidays, with a safe-to-spend figure and .ics export.',
    steps: [
      'Use the month selector to move the grid. Days with bills, income, debt, savings or holidays carry a marker; select a day for its detail.',
      'Read safe to spend as cleared cash across active current accounts, minus bills due before the next scheduled income, minus savings contributions in that window. With no income scheduled, the window runs to month end.',
      'Choose Export .ics to import the next 12 months into Google or Apple Calendar. Stable UIDs mean re-importing updates events instead of duplicating them.',
    ],
    notes: [
      'The calendar bill total is the same scheduled-bill total the Bills ledger uses.',
      'Card balances are not subtracted twice: only the bills and contributions in the window reduce the figure.',
    ],
  },
  {
    id: 'forecast',
    group: 'Overview',
    title: 'Forecast and what-if',
    summary: 'Twelve months of cash from scheduled bills, PIP and Universal Credit, debt payments and savings contributions, with a scenario you can compare.',
    steps: [
      'Read the projection from your As-of date. The first row covers only what is left of that month, so a payment already reflected in the balance is not counted twice.',
      'Check the lowest month end, the months below zero and the assumptions list. Income is scheduled PIP and Universal Credit only; recorded pay is not extrapolated.',
      'Choose Start a scenario to change bills by a percentage, add an extra debt or savings payment, override income or add a one-off expense.',
      'Compare the What-if column with the real figure, then choose Clear scenario. A scenario exists only on this page and never edits the budget.',
    ],
    notes: [
      'Owed to you is shown on each row but is never treated as cash.',
      'The forecast starts at the As-of date, so move that date forward after reconciling to keep it accurate.',
    ],
  },
  {
    id: 'progress',
    group: 'Overview',
    title: 'Debt, savings and year over year',
    summary: 'Plan a debt payoff, see whether each savings target is on track, and compare this month or year with the same period last year.',
    steps: [
      'Choose Snowball to clear the smallest balance first or Avalanche to clear the highest interest rate first, then enter any extra monthly payment.',
      'Read the payoff date, interest paid and interest saved. Nothing is written until you choose Apply planned payments, and then only each debt monthly payment changes.',
      'Review savings on track: the balance, target, target date, required monthly amount and whether the current contribution reaches it.',
      'Switch between this month and the whole year to compare income, expenses, categories and provider spend with the previous year.',
    ],
    notes: [
      'A savings account with no target date still shows a projection, but there is no required monthly figure to compare against.',
      'Year-over-year comparisons need an earlier year in the budget; a fresh budget shows a clear no-history notice rather than invented figures.',
    ],
  },
  {
    id: 'reports',
    group: 'Overview',
    title: 'Reports and category targets',
    summary: 'Category and tag spending for a month or the whole year, a twelve-month trend, and report-only monthly targets.',
    steps: [
      'Choose Show this month or Show whole year, then read the category table with rows, spend, share and remaining target.',
      'Type a monthly target against a category and leave the field to save it; clear the field to remove the target.',
      'Review the Targets section for on-track, close-to-target and over-target states, and the Tags table for tagged spending.',
      'Export the report as CSV or Excel, or print it and choose Save as PDF.',
    ],
    notes: [
      'Reports count ordinary expense rows only: transfers and generated bill rows are excluded, so the total is a categorised-spend view rather than the dashboard expense figure.',
      'Targets are report-only. They never change a balance, a total, a locked month or any calculation, and they are not written to the budget changelog.',
      'The yearly view compares twelve months of spend against twelve monthly targets.',
    ],
  },
  {
    id: 'transactions',
    group: 'Ledger',
    title: 'Transactions',
    summary: 'Every movement in the budget, including transfer legs, refunds, categories, free-form tags and linked people or provider rows.',
    steps: [
      'The log opens on the current month and rolls over by itself; pick All months (or another month) in the month box to browse older rows, and free text searches every month whatever the box says.',
      'Add, edit or delete rows in open months; choose one category and up to eight comma-separated tags when useful.',
      'Record a transfer between your own accounts as one transfer — both legs and the balance effect are created together.',
      'Use History on a row to inspect the recorded before/after values and revert an edit or addition.',
      'Deleted transactions, accounts, people, cards and bills wait under Settings → Data → Deleted items; Restore brings one back and records its own audit entry.',
      'Restoring a removed account also moves its ledger rows back from the account they were shifted to, unless a row has since been put on another account.',
      'On iPhone, a financehub://add link opens this form prefilled for a Shortcuts action: financehub://add?amount=4.20&note=Coffee&account=Current&date=2026-12-03. Only a real account, an Income or Expense type and a two-decimal amount are accepted.',
    ],
    notes: [
      'Refund treatment follows the original row type so totals are not inflated.',
      'A transfer never counts as income or expense; it only moves the balance. Its category and tags are applied to both legs.',
      'Categories and tags are optional labels: they are included in CSV exports and filters, but never change a total, balance or locked month.',
      'Reverting a locked-month row is refused until that month is unlocked.',
    ],
  },
  {
    id: 'income',
    group: 'Ledger',
    title: 'Income',
    summary: 'PIP and Universal Credit payment dates, amounts and target-year totals.',
    steps: [
      'Review the schedule for each income source; these dates and amounts feed Monthly and Dashboard.',
      'Add or adjust an expected payment in an open period.',
      'Check that past locked months keep their saved values while future months pick up the change.',
    ],
    notes: [
      'Change income here rather than inventing a transaction, so the schedule stays consistent.',
      'Totals shown are for the budget target year in Settings.',
    ],
  },
  {
    id: 'accounts',
    group: 'Ledger',
    title: 'Accounts',
    summary: 'Bank accounts, opening balances, targets and running ledger balances.',
    steps: [
      'Add an account with its opening balance and the balance anchor date it belongs to.',
      'Set an optional target balance; progress is calculated from the engine’s running balance.',
      'Reconcile the ledger balance against the bank statement and correct any missing rows in Transactions.',
    ],
    notes: [
      'Opening balances belong on the account record, never in a transaction.',
      'Changing the anchor date shifts cumulative balances, so keep it fixed once real data exists.',
    ],
  },
  {
    id: 'cards',
    group: 'Ledger',
    title: 'Cards',
    summary: 'Credit limits, current balances and utilisation for each card.',
    steps: [
      'Add a card with its limit, opening balance and any promotional rate.',
      'Record spending and card payments through Transactions. Choose Card payment to move money from the main account, or pick another bank account in Pay from account.',
      'Watch utilisation and the minimum-payment hints when planning the month.',
    ],
    notes: [
      'Card spending counts as an expense when it happens; paying the card creates two linked transfer legs, so the card and the chosen bank account both update without counting the payment as spending again.',
      'A balance over the limit is flagged in the card summary.',
    ],
  },
  {
    id: 'people',
    group: 'Ledger',
    title: 'People',
    summary: 'Money you lent, repayments received and what is still owed to you.',
    steps: [
      'Add a person with their opening balance, then record money lent and repayments against them. A person is also an account in the transaction log, rules, imports and statements.',
      'Choose whether the person’s balance counts as owed to you or is record only, like Dan. You can change this later with the Owed to me checkbox on People.',
      'Read the running balance to see what is still owed.',
      'Use the People sign-ins section on People, or Settings → People, to give somebody a read-only statement at #people. The table lists the people who owe you, their username and whether a sign-in exists. Passwords are never stored and cannot be shown: choose the person and create the sign-in again to reset a password. In a signed-in workspace the sign-in is stored in the cloud, so the person can open it on their own phone or computer. Their page shows the budget owner, links to the main FinanceHub website, and includes a feedback box for corrections or suggestions.',
    ],
    notes: [
      'People balances that count as owed are included in Dashboard totals and month-end snapshots. Record-only people keep their ledger rows but add nothing to what is owed.',
      'Renaming a person also updates their People sign-in record.',
      'Feedback left on a statement appears in People sign-ins on the People page. In a local workspace it is stored only on this device and also shows in the topbar Feedback inbox.',
    ],
  },
  {
    id: 'bills',
    group: 'Ledger',
    title: 'Bills',
    summary: 'Bill definitions, link sheets, standing overrides and one-off changes; the monthly run is on Monthly.',
    steps: [
      'Add a bill with its amount, due day, method and an optional provider sheet.',
      'Edit a bill in place; the ... button on its row stops it from this month or removes it from a planned year.',
      'Add a dated change in Bill changes by picking one of three choices: move a date, change an amount, or stop the bill.',
      'Mark a bill inactive to stop it appearing in future months while keeping its past rows; stopped bills sit behind the Stopped count.',
    ],
    notes: [
      'A dated change wins over the base amount from its effective date onward.',
      'A bill linked to a provider sheet shows that plan’s amount and is changed on the provider page, never here.',
      'Rent’s monthly charge and payment are changed on the Rent page.',
    ],
  },
  {
    id: 'holidays',
    group: 'Ledger',
    title: 'Holidays',
    summary: 'Trips, dates, payments and booking details.',
    steps: [
      'Add a trip with its destination, dates and expected total.',
      'Use Add cost line for bookings, parking and insurance; link a transaction from the log and attach a photo or PDF receipt.',
      'Expand the trip to open a linked transaction or attachment, and compare planned against actual spend as the trip approaches.',
    ],
    notes: [
      'Holiday spend still belongs in Transactions for the budget totals.',
      'Holiday totals from the original workbook are kept as reference text.',
    ],
  },
  {
    id: 'rent',
    group: 'Providers',
    title: 'Rent',
    summary: 'The rent agreement and ledger: liability, payment date, weekly charge and running balance.',
    steps: [
      'Use Guided setup → Rent agreement to record the landlord, rent you are liable for, agreement type and payment day.',
      'Use Rent on Bills for a dated change that keeps earlier months intact.',
      'Add ledger entries for charges and payments; the balance rolls forward month by month.',
    ],
    notes: [
      'The provider card in Guided setup edits the address, tenancy dates, reference, logo and links.',
      'Custom provider names and logos appear in the sidebar, the topbar and the provider page banner.',
      'Later rent years are kept in their own year block, so the 2026 view contains only 2026 entries; use the year selector to read 2027 and roll the target year to edit it. A rent change updates the balance chain, so the next year starts from the edited close. Recalculate later years rebuilds every saved block from the live close on demand.',
    ],
  },
  {
    id: 'water',
    group: 'Providers',
    title: 'Water',
    summary: 'Water statements: bills, payments, the monthly plan and the running balance.',
    steps: [
      'Record each bill period with its bill and payment amounts.',
      'When the monthly plan changes, update the future payment rows on the Water page; earlier months stay intact.',
      'Check the balance at the As-of date against the latest statement.',
    ],
    notes: [
      'Balance = previous balance + payment − bill for each period.',
      'Bill periods arrive half-yearly, so several rows share a payment month.',
    ],
  },
  {
    id: 'councilTax',
    group: 'Providers',
    title: 'Council Tax',
    summary: 'Council Tax charges, instalments and direct debit payments.',
    steps: [
      'Review the dated entries for the year; each row holds a charge or a payment.',
      'Add or adjust an entry in an open period.',
      'Keep the account reference and portal link current in the provider card.',
    ],
    notes: [
      'Do not overwrite a finished year to make a new year fit; start a new ledger or adjust future rows.',
      'The monthly payment and balance at the As-of date are shown above the ledger.',
    ],
  },
  {
    id: 'parkXmas',
    group: 'Providers',
    title: 'Park Xmas',
    summary: 'Park Christmas Savings: plan payments in and withdrawals out.',
    steps: [
      'Record each monthly payment into the plan.',
      'Add the withdrawal when the balance is spent, so the ledger closes at zero.',
      'Keep the account name and number in the provider card.',
    ],
    notes: [
      'This is a savings plan rather than a bill: payments set money aside instead of paying a charge.',
      'The statement field holds the plan’s own reference text.',
    ],
  },
  {
    id: 'pureCremation',
    group: 'Providers',
    title: 'Pure Cremation',
    summary: 'The Pure Cremation monthly plan and payment history.',
    steps: [
      'Record each monthly plan payment.',
      'Keep the payment account and payment day up to date in the provider card.',
      'Check the running balance against the plan statement.',
    ],
    notes: [
      'The latest balance at the As-of date is shown with the account details.',
      'Provider logins live in the encrypted credential vault, never in the ledger.',
    ],
  },
  {
    id: 'ovo',
    group: 'Providers',
    title: 'Ovo',
    summary: 'Ovo Energy statements, payments and running balance.',
    steps: [
      'Add each statement period with its bill and payment.',
      'Use the plan field for the tariff name.',
      'Reconcile the balance with the latest statement.',
    ],
    notes: [
      'Monthly and quarterly billing are both supported by adding the relevant periods.',
      'A payment can be recorded before its bill without breaking the running balance.',
    ],
  },
  {
    id: 'o2',
    group: 'Providers',
    title: 'O2',
    summary: 'O2 contract bills, price tiers and the remaining contract months.',
    steps: [
      'Record the contract details and each price tier with its start date.',
      'Add monthly charges and payments as ledger rows.',
      'Read the remaining months — they are derived from the contract end date, never stored.',
    ],
    notes: [
      'Account and mobile numbers are edited in the provider card during onboarding.',
      'A new tier starts a new price period; earlier months keep the old tier.',
    ],
  },
  {
    id: 'virgin',
    group: 'Providers',
    title: 'Virgin Media',
    summary: 'Virgin Media contract bills and price tiers.',
    steps: [
      'Keep the contract length, end date and tiers current.',
      'Record each monthly charge and payment.',
      'Check the derived remaining months against the contract.',
    ],
    notes: [
      'The contract summary appears above the ledger, with the account number when shown.',
      'Custom logos and names from Guided setup apply here too.',
    ],
  },
  {
    id: 'setup',
    group: 'Tools',
    title: 'Setup',
    summary: 'First-run setup in four steps: home, income, benefits and bills, bank accounts, check bills and safe to spend. The full guided setup is one tap away.',
    steps: [
      'On a new budget, choose rent, mortgage or own outright and enter the monthly payment. Enter monthly take-home pay and pay day, choose whether you get PIP or Universal Credit, and set how many bank accounts to budget. Create my starter budget builds from these answers; owning outright adds no rent or mortgage bill.',
      'Tick the monthly bills you pay, set how many of each, and change the example cost to each real bill. The list covers council tax, gas, electricity, water, broadband, mobile phones, landline, TV Licence, TV streaming, home, car, pet and life insurance, and boiler cover. Every selected item becomes an editable bill.',
      'Add the chosen bank accounts with their cleared balances, or choose Import a bank statement instead. After the import, Return to setup brings you back to finish. A benefits household can also add the next PIP or Universal Credit payment on the result step.',
      'Check the built bills: edit names, amounts and due days, remove any, or add another. Open the safe-to-spend result, then Open dashboard. Use Use full guided setup for budget basics, people, the rent agreement, providers and transactions.',
    ],
    notes: [
      'Regular monthly income is saved as an income source. Its pay day sets the next-income window for safe to spend, and it feeds the 12-month forecast; edit or remove it later on the Income page.',
      'The starter wizard keeps its progress on this device only while setup is unfinished, and removes it when you open the dashboard. It never changes an existing budget.',
      'Existing budgets and the demo workspace open the full guided setup. The template library includes Rent household, Single household, Benefits household and Mortgage household; Own outright removes the mortgage bill.',
      'Removing a provider only hides it and its sidebar entry; the ledger, payments and bills are kept and can be added back at any time.',
      'Once the starter wizard is finished and the budget has accounts or transactions, Setup leaves the sidebar; ongoing changes live in Settings.',
    ],
  },
  {
    id: 'statements',
    group: 'Tools',
    title: 'Statements',
    summary: 'A filtered statement for one account with opening balance, movements and a running balance.',
    steps: [
      'Pick an account, person or card, a year (or All years) and a month, or choose All months.',
      'Review the opening, repaid/lent and closing balances with every movement in between.',
      'Export the filtered statement as a CSV.',
    ],
    notes: [
      'Statements are a report — edit the underlying rows in Transactions.',
      'Locked months are included exactly as they were closed. All years puts every matching movement in date order.',
    ],
  },
  {
    id: 'evidence',
    group: 'Tools',
    title: 'Evidence packs',
    summary: 'Printable and Excel packs for a provider dispute, a month close or benefits evidence, built from this budget.',
    steps: [
      'Choose Provider dispute, Month close or Benefits, then pick the provider, year or month the pack should cover.',
      'Check the summary and the previewed sheets before exporting.',
      'Choose Print / Save PDF to open the print dialog, or Export Excel for a workbook with every sheet.',
    ],
    notes: [
      'A locked month uses its frozen snapshot; an open month is labelled live figures and must not be presented as a closed month.',
      'Packs never include provider credentials, tokens, vault fields or full account numbers.',
      'A provider pack is only produced when that provider-year has statement rows; an empty template is never invented.',
    ],
  },
  {
    id: 'import',
    group: 'Tools',
    title: 'Import',
    summary: 'Import a bank CSV or your own Starling feed: review every row, put a person’s payments on their account, then append — nothing posts until you confirm.',
    steps: [
      'Choose a CSV and confirm the columns and account. On iPhone, open it from Files or send it from Mail or another app with Share → FinanceHub, and it lands in this same review grid.',
      'On Windows or iPhone, you can instead save a Starling personal access token and fetch settled transactions from the lock cutoff through today. On a phone the token sits in the iOS Keychain, and the phone itself calls Starling. Settled and pending rows arrive ticked, and the section shows Starling’s cleared, effective and pending balances for the selected account.',
      'In the Starling section, give a person the name forms your log uses — Daniel Champion, Dan Champion, Dan — and the category, such as Loan. Create rule saves those names as one person rule (a names row plus an optional category row on Import rules) that puts matching pulled rows on that person’s account; the category applies only when the bank line names it. Choosing a person on one row changes only that row. Change any row’s Account in the review grid if a match is wrong.',
      'Review duplicate warnings and rejected rows, and fix the file before continuing.',
      'Confirm to append the rows, then reconcile the account against its statement.',
    ],
    notes: [
      'Imports never post into locked months and never silently overwrite existing rows.',
      'File size and row limits are shown before an import starts.',
      'The Starling feed is Starling’s own personal API, not Open Banking. Its token stays in the Windows encrypted store or the iOS Keychain, pending items are included and ticked, and you can forget or revoke the token. Rows dated up to today can be added even when the As-of date lags behind; adding one moves the As-of date forward, up to today.',
      'A Starling row put on a person’s account is one row, not a second copy: once it is added, the running Starling balance includes it and people who owe you see it added to what they owe. A row before the balance anchor is already in the opening balance for a tracked person, so the Starling figure does not move again; a visibility-only person’s row still comes out of Starling. Person accounts are only offered on a Starling import. Saving a rule moves no money; a rule only suggests during review, and nothing is posted until you add the rows.',
    ],
  },
  {
    id: 'rules',
    group: 'Tools',
    title: 'Import rules',
    summary: 'Merchant and person rules that suggest a category, tags and an import account during review — they can never move a balance or total.',
    steps: [
      'Add a rule: choose description, account or amount, a condition and a pattern, then the category, tags and optional import account it should suggest.',
      'Give lower priority numbers to rules that should win. The first enabled match is used; suggestions are not merged.',
      'Choose Test to count matching rows and their money against your existing history without changing anything.',
      'Open Import and load a CSV. Matching rows show their category, tags and the rule name; edit any row before adding it, or use Apply rule suggestions in bulk.',
    ],
    notes: [
      'Rules set descriptive fields and choose the import account only. Transfer and Refund treatment stays manual because it changes totals.',
      'Rules run only in the import review grid; manual entry and bank sync are untouched.',
      'Merchant normalisation strips card references, statement dates and reference numbers of four digits or more. The page shows a live before/after example.',
    ],
  },
  {
    id: 'alerts',
    group: 'Tools',
    title: 'Notifications',
    summary: 'In-app alerts for bills due soon, low account balances and high card use, plus a monthly digest of what changed.',
    steps: [
      'Open the bell in the top bar or Tools → Notifications to see current alerts.',
      'Read the What changed section for the selected month: income, expenses, scheduled bills, the month-end account balance and what people owe, each against the month before, with the change shown in pounds.',
      'Below those figures are the budget changelog entries recorded in that month, so a moved number can be traced to the edit that moved it.',
      'Mark an alert read after dealing with it, or tick several alerts and choose Delete selected to remove a batch from the list and the bell.',
      'Use Open to jump to the bill, account or card that caused the alert.',
    ],
    notes: [
      'Alerts are derived from the loaded budget. Reading or deleting one never changes a balance, bill or locked month; a later alert with a new date or month still appears.',
      'The read and deleted state travels with the budget document, but the reminder itself is in-app only — no email or push notification is sent.',
    ],
  },
  {
    id: 'health',
    group: 'Tools',
    title: 'Data health',
    summary: 'An integrity centre that flags account names, duplicates, unmatched bills, gaps in imports, provider year-chain breaks, linked bills, locked-month drift, statement-versus-snapshot differences, dormant accounts and sync conflicts, and repairs the dead records in one save.',
    steps: [
      'Open Tools → Data health after an import, a restore, a year rollover or a month close.',
      'Read critical and warning findings first, then open the screen named by the finding to review the underlying rows.',
      'Use One-click fixes to preview every dead record — a bill change with no bill, a bill linked to a missing link sheet, a generated row left by a deleted bill — then apply them together.',
      'Use the Checks run table to confirm which rules passed. Reopen the page after an edit to recalculate every finding.',
    ],
    notes: [
      'The checks never delete, merge or rewrite anything; they only read the loaded budget. One-click fixes are the only place this page changes data, and they list every change before it applies.',
      'A one-click fix only touches records no balance or total counts, so applying one cannot move a figure. Anything that needs a decision — an unknown account, a duplicate, a drifted lock, a hidden provider ledger — stays a finding you review yourself.',
      'A lock that no longer matches live balances means history changed after the month was closed. Unlock it only when the close itself is wrong.',
      'The statement check reruns each locked month\'s account statement and compares its closing balance with the figure the lock recorded, so a later edit that changed history behind the lock is named with both figures and the difference.',
    ],
  },
  {
    id: 'settings',
    group: 'Tools',
    title: 'Settings',
    summary: 'The single source of truth: accounts, people, cards, bills, provider logins, sync, backups and the sidebar layout.',
    steps: [
      'Use the Account, People, AI, Budget, Data and App tabs to reach every group without scrolling through one long page.',
      'Open the credential vault to store provider logins, and People sign-ins under the People tab to create read-only #people access that works on the person’s own device.',
      'In a local-only workspace, App lock sets a 4–8 digit PIN, a 1–30 minute idle window and a Lock button in the top bar. It applies to this device only and starts locked the next time the workspace opens.',
      'Set the budget year, As-of date, anchor date, theme and Menu layout.',
      'Export a JSON backup, restore the imported workbook, or manage sync and local data in Data & backups.',
      'For a protected copy, enter a backup passphrase and export an encrypted backup. One automatic encrypted restore point is created each day and the newest 30 stay on this device, alongside the newest seven manual restore points.',
      'Compare a restore point before restoring it: the panel lists each section with what exists only in the point, only in the budget now, and what changed. Tick the sections you want back and restore those alone; settings and month locks are compared but only a whole restore replaces them.',
      'In Settings → Sync conflicts, review both versions, export a copy, or purge the retained conflict history once nothing needs reviewing. The purge removes local and cloud conflict copies only; every budget record stays intact.',
      'Add a passkey under Account security, check the devices signed in to the account, mark one revoked or sign out everywhere, or delete the cloud account and its records permanently.',
    ],
    notes: [
      'Menu layout hides items and moves them between sections, Tools items included; only Settings is always shown, so the sidebar can never lose the way back to this screen.',
      'Provider credentials are encrypted with your vault passphrase; the app never stores them as plaintext. You can change the passphrase from the unlocked vault, and an optional hint is stored unencrypted so the locked screen can show it. On the iPhone the Face ID lock covers the app, so a vault you open stays open while the app runs.',
      'The app lock is a screen barrier, not encryption. Its PIN is stored as a slow hash, cannot be recovered, and removing the lock does not delete anything; the budget data itself stays as protected as the device store.',
      'A device joins the list when it signs in and updates its last-seen time while it stays open. Revoking marks it here and deletes no budget record; Sign out everywhere ends every session through the auth service, including this one.',
    ],
  },
  {
    id: 'changelog',
    group: 'Tools',
    title: 'Budget changelog',
    summary: 'Your budget history: bills, balances, people and month-end figures. Only budget changes are recorded, never app release notes.',
    steps: [
      'Search by month, account, bill or wording to find an earlier change.',
      'Review month-end entries and any custom notes kept with the budget.',
      'Add a custom change to record a decision the app cannot infer.',
    ],
    notes: [
      'The changelog is part of the budget document and is included in backups and sync.',
      'Month-end locks and unlocks are recorded with their close summary. Routine edits no longer add a Budget change line; the per-record audit keeps that trail.',
      'Editing a preference such as the menu layout creates no entry. If nothing in the budget changed, nothing is logged.',
      'App release notes are not part of the budget. They live in the separate Application changelog, which keeps every release.',
    ],
  },
  {
    id: 'assistant',
    group: 'Tools',
    title: 'AI assistant',
    summary: 'A proactive money brief when you open it, plus suggested questions and changes to any budget record through the FinanceHub agent hosted on camelRun.',
    steps: [
      'Open AI assistant. It starts with a local money brief from your budget: safe to spend, next bill and forecast warning.',
      'When the hosted agent is ready, it writes a short summary of the same points. Choose a suggested question or ask about any part of the budget: balances, bills, transactions, holidays, income, savings, debts, assets, accounts, targets, expiries, locked months, provider records or settings such as the As-Of date. No API key is needed in the app. Cloud account workspaces must be signed in; local and demo workspaces use a private device key.',
      'The agent can add, change or remove any budget record, including holidays and cost lines, bills and bill changes, transactions, accounts, cards, people, PIP and UC payments, regular income, savings, debts, assets, category targets, expiries and month locks. Each requested change appears as a card with Apply; nothing is saved until you press it, and a change that no longer fits the budget is refused with the reason.',
      'Open Settings → AI to see the hosted agent, check the connection, or clear this workspace\'s conversation.',
      'On Import, Guess with AI uses the same agent to suggest categories, tags and accounts for the staged rows.',
    ],
    notes: [
      'The local money brief is built on this device from the same figures as Dashboard and Calendar, so it still works when the hosted agent is off.',
      'When the hosted agent is ready, the app sends the same budget snapshot and local brief to the brief endpoint for a short written summary. That call is stateless, proposes no actions, is not kept as a conversation on camelRun and is cached on this device until the brief changes or 12 hours pass.',
      'Each question sends the budget snapshot — the whole budget, including accounts, bills, transactions, holidays, income, savings, debts, assets, targets, expiries, locked months, provider records and settings — and your message through this site\'s own function to camelRun, which hosts the agent. Attachment files on holidays are left out. The conversation is kept in a private agent per workspace on camelRun; Clear conversation deletes it. Account workspaces verify your Supabase session on the server; local and demo workspaces use a random device key that is not linked to your account.',
      'The camelRun tenant key stays on the server and is never written to the budget, a backup, sync or the app bundle.',
      'An AI answer can be wrong; check the amount before applying a change.',
    ],
  },
  {
    id: 'debts',
    group: 'Ledger',
    title: 'Debts',
    summary: 'Every loan, credit agreement and amount owed, with the monthly payment and due date.',
    steps: [
      'Add each debt with the amount still owed, the agreement type and the monthly payment.',
      'Set the due day so it matches the agreement or the statement.',
      'Update the balance after a payment; the total owed and monthly commitments follow.',
    ],
    notes: [
      'Debts are part of the budget document, so they sync and are included in JSON backups.',
      'This section tracks agreements and balances; it does not move money or post transactions.',
    ],
  },
  {
    id: 'savings',
    group: 'Ledger',
    title: 'Savings',
    summary: 'Savings and ISA accounts with balances, account details, targets and regular contributions.',
    steps: [
      'Add each account with its provider, type (ISA, easy access, fixed rate), sort code and account number.',
      'Record the current balance and an optional target to see progress.',
      'Set a monthly contribution and day to track regular saving.',
    ],
    notes: [
      'Account details are stored in the budget document; keep backups somewhere protected.',
      'Savings balances are recorded here and are separate from the balances on Accounts.',
    ],
  },
  {
    id: 'appChangelog',
    group: 'Tools',
    title: 'Application changelog',
    summary: 'Release history for each build, with the build id, dates and the Windows installer download.',
    steps: [
      'Open it from Tools, or from the link on the login page before you sign in.',
      'Check the build id and date to confirm which version is running on this device.',
      'Use Download for Windows to rebuild and save the installer for this exact build.',
    ],
    notes: [
      'The application changelog is regenerated from CHANGELOG.md on every build, so it always matches the running code.',
      'Budget history stays in the separate Budget changelog, which is part of the budget and included in backups.',
    ],
  },
  {
    id: 'guides',
    group: 'Tools',
    title: 'Guides',
    summary: 'This page: the complete section-by-section guide, with the month-end and new-year workflows at the end.',
    steps: [
      'Read the Basics first: workspaces, saving and navigation.',
      'Jump to any section from the contents list.',
      'Scroll on to the month-end and new-year workflows for step-by-step help.',
    ],
    notes: [
      'Sidebar tooltips repeat the one-line purpose of each section without leaving the current screen.',
      'The guide describes the app as shipped; your workspace data stays exactly as you left it.',
    ],
  },
];
