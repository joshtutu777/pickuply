import type { LegalSection } from "@/components/legal-document";

// Draft for legal review. Shown only after this version is published.
// Review notes and the code each claim was checked against are in
// docs/legal/DRIVER_TERMS_DRAFT.md. Keep both copies in step.
// Every [bracketed] item must be resolved before publication.

export const driverTermsVersion = "driver-terms-v3";
export const driverTermsTitle = "Pickuply Driver Agreement";
export const driverTermsEffective = "[Effective date to be set on publication]";

export const driverTermsSections: LegalSection[] = [
  {
    id: "agreement",
    heading: "Parties and acceptance",
    paragraphs: [
      "This Driver Agreement (\"Agreement\") is between you and [legal name of the operating entity], which does business as Pickuply (\"Pickuply,\" \"we,\" \"us\"). It governs your use of the Pickuply website and app (the \"Platform\") to offer and perform pickup, delivery, and hauling services for customers. This is Pickuply's general agreement for drivers throughout the United States and applies in every state and locality where Pickuply makes the Platform available.",
      "You accept this Agreement by checking the acceptance box or taking the other acceptance step shown on the Platform. Pickuply records the version you accepted and the time. The Pickuply Privacy Policy explains how we handle personal information.",
      "A \"Market\" is a service area that Pickuply defines on the Platform. A \"Job\" is a customer request for pickup and delivery, a free-item pickup, a store pickup (including from home improvement and construction suppliers), or junk removal and hauling. The Market Annex at the end of this Agreement is part of it.",
    ],
  },
  {
    id: "independent-contractor",
    heading: "Independent contractor relationship",
    paragraphs: [
      "You and Pickuply agree that you are an independent contractor. This Agreement does not create an employment, partnership, joint venture, franchise, or agency relationship, except for any limited payment collection role described in the earnings section.",
      "You decide whether, when, and how often to use the Platform. Pickuply does not set hours, shifts, or a minimum number of Jobs, and does not require you to accept any Job. You choose the areas you want to cover within the Markets where you are authorized.",
      "You are free to work for yourself and for others, including through other platforms, and to carry on any other occupation or business.",
      "You control the manner and means of performing each Job, including your route, equipment, and methods, subject to the customer's instructions, the law, and the safety, verification, and conduct standards in this Agreement. [Counsel to review which standards are compatible with contractor status.]",
      "Except as the law requires or Pickuply agrees in writing, you provide your own vehicle, phone, tools, and equipment and pay your own business expenses, including fuel, tolls, parking, maintenance, insurance, permits, and disposal costs. You are responsible for the taxes the law places on you. Except as the law requires or the Market Annex provides, Pickuply does not currently withhold taxes or provide employee benefits, workers' compensation, or unemployment insurance.",
      "You may not represent yourself as a Pickuply employee or bind Pickuply to any obligation.",
    ],
  },
  {
    id: "eligibility",
    heading: "Eligibility and documentation",
    paragraphs: [
      "To apply, you must be at least 18 years old [or any higher age in the Market Annex], legally able to perform services in the United States, and hold a valid driver's license for each vehicle you will operate.",
      "You must give accurate and complete information, including your legal name, contact details, home address, a current photo of yourself, your driver's license and its expiration date, proof of insurance and its expiration date, and details of your vehicle. Pickuply may ask for more information or documents.",
      "Keep your information and documents current. Upload renewals before they expire, and stop performing Jobs and tell Pickuply promptly if your license is suspended or revoked, your insurance lapses or changes in a way that affects this work, or you otherwise stop meeting these requirements.",
      "Your account is personal to you. Do not share it or let anyone else perform a Job in your place.",
    ],
  },
  {
    id: "application-review",
    heading: "Application review",
    paragraphs: [
      "Submitting an application does not entitle you to approval. Pickuply reviews applications and may approve an application, ask for changes, or decline it. Pickuply may decline an application for ordinary reasons, such as incomplete or unverifiable information, not meeting eligibility or Market requirements, or limited need in a Market.",
      "An ordinary decision to decline an application is not a disciplinary action. Pickuply may reopen a declined application. Suspension and disciplinary removal are covered separately below.",
      "Approval does not put you online. You choose when to go online.",
    ],
  },
  {
    id: "responsibilities",
    heading: "Driver responsibilities",
    paragraphs: [
      "For each Job you take, you agree to: review the Job details before offering; arrive within the agreed time; perform the Job with reasonable care and skill; follow the customer's reasonable instructions about access and placement; keep the customer informed through the Platform about delays or problems; and record each step of the Job accurately in the Platform.",
      "Take only Jobs you can perform safely with your vehicle, equipment, and available help. If you describe yourself as offering light load service, take Jobs that do not require heavy lifting. If you describe yourself as offering full service, be prepared to load, carry, and unload, including heavier items and stairs where the Job calls for it.",
      "If you bring a helper, you are responsible for selecting, directing, and paying that helper and for the helper's compliance with this Agreement. [Counsel and owner to decide whether helpers are allowed and whether they need screening or identification.]",
      "Pickuply may make guidance on using the Platform available. [Counsel to decide whether any orientation may be required.]",
    ],
  },
  {
    id: "market-authorization",
    heading: "Market-specific authorization",
    paragraphs: [
      "Approval of your account and authorization to work in a Market are separate. You may take Jobs only in a Market where Pickuply has authorized you and where bookings are open.",
      "Your home address determines your initial Market. Once approved, you may ask to join another Market that is recruiting. Each Market may have its own requirements, described in the Market Annex.",
      "Where a Market requires reviewed credentials, you cannot take new Jobs there while a required credential is missing, expired, rejected, or replaced and awaiting review. Pickuply may pause or end your authorization for one Market without affecting others.",
    ],
  },
  {
    id: "vehicle",
    heading: "Vehicle requirements",
    paragraphs: [
      "Use only a vehicle that is listed on your account and that you own or are legally entitled to use for paid delivery and hauling. The Platform currently accepts cars, SUVs, pickup trucks, vans, box trucks, and trailers, subject to any Market limits.",
      "Each vehicle must be properly registered, in safe operating condition, and suitable for the size and weight of the load. If a Job requires a particular vehicle type, use that type. Obey weight, size, towing, and load-securement laws, and secure and cover loads so that nothing can fall or blow out.",
      "Tell Pickuply before using a different vehicle for Jobs.",
    ],
  },
  {
    id: "insurance",
    heading: "Commercial delivery insurance",
    paragraphs: [
      "At your own expense, you must maintain automobile liability insurance that meets the law and covers your use of each vehicle for paid delivery and hauling in every Market where you work. Many personal auto policies exclude or limit coverage for delivering goods for a fee. You are responsible for confirming with your insurer that your policy covers this work.",
      "You must also carry any cargo, general liability, workers' compensation, or other insurance that the law or the Market Annex requires. [Insurance adviser and counsel to set minimum types and limits.]",
      "Provide proof of coverage when asked. Pickuply's review of a document is not a determination that your coverage is adequate or that a claim will be paid.",
      "This Agreement does not currently provide you with any insurance. Do not rely on Pickuply for auto, cargo, liability, health, disability, or workers' compensation coverage. [If Pickuply later obtains coverage that extends to drivers, counsel to describe it here from the actual policy.]",
      "Report any accident, injury, theft, or property damage connected with a Job to Pickuply promptly and to your insurer as your policy requires.",
    ],
  },
  {
    id: "permits",
    heading: "Permits and regulatory requirements",
    paragraphs: [
      "You are responsible for obtaining and maintaining every license, registration, permit, and authority that applies to the services you perform. Depending on the Job and location, these may include motor carrier or household goods mover registration, a commercial driver's license, waste hauling permits or franchises, and local business licenses.",
      "Do not offer on a Job that you are not legally authorized to perform. Provide evidence of required permits on request and follow the rules that come with them.",
      "Pickuply's acceptance of your application or documents is not a representation that you hold, or do not need, any government approval.",
    ],
  },
  {
    id: "screening",
    heading: "Background and driving record checks",
    paragraphs: [
      "Where the law requires it, or where the Market Annex says Pickuply requires it, you must complete a criminal background check, a driving record check, or both before you are authorized to take Jobs, and again at the intervals required.",
      "Before Pickuply obtains a report from a consumer reporting agency, it will give you a separate disclosure and ask for your written authorization. This Agreement is not that authorization. You will receive any notices and have any rights to dispute a report that the law provides.",
      "This section does not state that any check has been performed. [Counsel to approve screening criteria and procedures for each Market before checks begin.]",
    ],
  },
  {
    id: "no-guarantee",
    heading: "No guaranteed work or earnings",
    paragraphs: [
      "Pickuply does not guarantee any number of Jobs, any level of earnings, or any hourly, daily, or other income. Your earnings depend on customer demand, your prices, your availability, competition from other drivers, and your expenses.",
      "Pickuply may recruit drivers in a Market before it opens to customers or paid bookings. Applying, being approved, or being authorized in a pre-launch Market does not mean that the Market will open, that it will open by any date, or that Jobs will be available. Do not spend money on a vehicle, equipment, insurance, or permits in reliance on a Market opening.",
    ],
  },
  {
    id: "job-selection",
    heading: "Job selection and acceptance",
    paragraphs: [
      "You can browse available Jobs in your Markets. You must be online to make an offer. Going offline stops new offers and does not affect Jobs you already have.",
      "Depending on the request, you may propose your own price, accept the customer's posted price, or counter with a different price. Offers must meet the minimum shown on the Platform. You may currently have one active offer per Job, and each Job accepts a limited number of offers.",
      "Before you send an offer, the Platform shows the offer amount and your estimated earnings after Pickuply's commission. An offer is a commitment to perform the Job at that price if the customer chooses it. Offers generally do not expire on their own. To withdraw an offer, contact Pickuply support before it is chosen. [Owner to decide whether to add in-app withdrawal.]",
      "You are assigned when the customer chooses your offer. Pickuply support may also assign you a Job or ask you to replace another driver. [Counsel and owner to confirm that support obtains the driver's agreement first.] Do not start a Job until the Platform shows that the customer's payment is secured.",
      "If the customer does not secure payment by the deadline, the assignment is released and your offer may become available again.",
      "You may not offer on your own request. Distances shown before assignment are approximate.",
    ],
  },
  {
    id: "earnings",
    heading: "Earnings, commission, and payouts",
    paragraphs: [
      "Commission. You are paid per completed Job. Your earnings are the offer amount minus Pickuply's commission. The commission is currently 15% of the offer amount. For example, on a $50.00 offer the commission is $7.50 and your earnings are $42.50. The rate in effect when you make your offer and the resulting amounts are stored and govern that Job. Pickuply may change the rate for future offers. Any change will be disclosed before you make an offer it applies to, and it does not affect amounts already stored.",
      "The customer currently also pays Pickuply a separate Service fee. That fee is added on top of the offer, is not deducted from your earnings, and is not part of your pay.",
      "Unless the law requires otherwise or Pickuply discloses a different arrangement before you take the Job, your earnings cover your costs for the Job, including disposal fees for junk removal. A disposal receipt is currently proof of disposal and does not create an additional payment. You may not charge the customer more than the agreed price or accept payment outside the Platform. Any change to the price of a booked Job must go through Pickuply support and be approved by the customer.",
      "When earnings arise. Earnings are recorded after the Job is completed and the customer's payment is collected. Collection happens when the customer confirms completion, or automatically when the review period, currently 24 hours, ends after you mark the Job complete if no problem has been reported. [Counsel to decide what the driver is owed if a completed Job cannot be collected, for example because the card hold expired.]",
      "Payouts. Payouts are currently made through Stripe. You must complete Stripe's setup and accept its terms to receive them. You can currently take Jobs before setup, but your earnings are held until setup is complete. Pickuply may, at its discretion, pay you by another method and record that payment.",
      "Earnings become eligible for transfer to your Stripe account after the payment funds become available and no hold applies. A transfer to your Stripe account is not a deposit to your bank. The timing of bank payouts depends on Stripe, your bank, and the payout schedule in use. Any date shown is an estimate.",
      "Holds and adjustments. Pickuply may hold earnings for a Job while a problem report or card dispute is open. If a customer receives a refund before your earnings are transferred, the Platform currently reduces those earnings by the refunded amount. After a transfer, Pickuply may seek recovery by reversing the transfer or deducting from future earnings. [Counsel and owner to define when a driver bears a refund or chargeback, any limit, and the notice and review process.]",
      "[Counsel option, payment collection: appoint Pickuply as your limited agent to accept payment from customers on your behalf, or use another structure counsel recommends.]",
      "Taxes. Provide accurate taxpayer information when Pickuply or Stripe requests it. Pickuply or Stripe may issue tax forms and make any withholding or reporting that the law requires. You are responsible for reporting your income.",
      "Pickuply does not currently collect sales or similar taxes on Jobs. You are responsible for taxes on your services that the law places on you. Where the law requires or permits Pickuply to collect and remit a tax on a Job, Pickuply may do so and will disclose that arrangement. [Counsel and tax adviser to confirm who is responsible for sales and similar taxes in each Market.]",
    ],
  },
  {
    id: "tips",
    heading: "Tips",
    paragraphs: [
      "Customers may choose to leave a tip through the Platform after confirming completion. You receive 100% of each tip. Pickuply takes no commission on tips.",
      "Tips are credited after the customer's tip payment succeeds and are paid out the same way as other earnings. A tip may be held during a dispute and adjusted or recovered if it is refunded.",
      "Tips are voluntary. Do not pressure a customer for a tip or make service depend on one.",
    ],
  },
  {
    id: "cancellations",
    heading: "Cancellations and failed deliveries",
    paragraphs: [
      "If you cannot perform a Job you have been assigned, tell Pickuply support as early as possible. Pickuply may reassign or cancel the Job. Repeated late cancellations or failures to arrive may lead to action under the suspension section.",
      "A customer may cancel a Job. Pickuply does not currently charge customers cancellation, waiting, or no-show fees. Except where the law requires otherwise, Pickuply does not currently pay earnings for a Job that is cancelled before completion.",
      "Pickuply may introduce or change such fees or payments in the future. Any fee charged to a customer will be disclosed before the customer confirms, and any amount payable to you will be disclosed before you take the Job it applies to. [Owner and counsel to decide whether drivers should receive anything for late cancellations or wasted trips.]",
      "If an item is materially different from the description, unsafe, or prohibited, do not load it. Tell the customer through the Platform and contact support or report a problem.",
      "If no one is available at drop-off, wait for the required period, currently at least 15 minutes, after recording your arrival, try to reach the customer through the Platform, and then report the no-show with a photo. Keep the items safe and follow Pickuply support's directions. Do not abandon items or leave them unattended without the customer's clear instruction. [Owner and counsel to set return and storage rules and any pay for them.]",
    ],
  },
  {
    id: "verification",
    heading: "Pickup and delivery verification",
    paragraphs: [
      "Record each step in the Platform when it actually happens: starting the trip, arriving, loading, and completing the Job.",
      "Upload the photos the Platform requires. For deliveries, this is at least one photo at pickup and one at delivery. For junk removal, this is at least one photo showing the completed work, plus a disposal receipt when the Job requires one.",
      "Photos must be genuine, taken by you for that Job, and show the items and their condition. Avoid capturing people, documents, or other private information. Proof photos cannot be edited or deleted after upload. They are visible to the customer and Pickuply and may be used to resolve disputes.",
      "Never mark a Job complete before it is complete. Pickuply does not currently track your live location. If an optional feature for attaching an approximate location to a proof photo is offered and you choose to use it, only Pickuply administrators can see that location.",
    ],
  },
  {
    id: "customer-property",
    heading: "Customer property",
    paragraphs: [
      "Use reasonable care to protect items in your custody and the premises you enter. Deliver items only to the agreed destination and recipient.",
      "Do not open, use, keep, sell, or dispose of a customer's items except as the Job requires. Do not pay for items on a customer's behalf or collect purchase money.",
      "Note existing damage in your pickup photos and report any loss or damage right away. Responsibility for loss of or damage to items is determined by applicable law and this Agreement. [Counsel to define the driver's cargo responsibility and any limits.]",
      "For junk removal, take items only to a facility legally authorized to accept them, or, where the customer agrees, to a lawful donation or recycling site. Illegal dumping is prohibited.",
    ],
  },
  {
    id: "prohibited",
    heading: "Prohibited items",
    paragraphs: [
      "Do not transport or dispose of: hazardous materials; chemicals; propane tanks; paint or solvents for disposal; weapons; drugs; cash; live animals; people; phones or other small high-value electronics; jewelry; goods you suspect are stolen; or anything illegal to possess, transport, or dispose of.",
      "The Market Annex may add restrictions. If you discover a prohibited item, decline it and tell Pickuply support.",
    ],
  },
  {
    id: "safety",
    heading: "Safety and conduct",
    paragraphs: [
      "Obey all traffic laws. Do not use a handheld device while driving except as the law allows.",
      "Do not perform a Job or remain available for Jobs while impaired by alcohol, cannabis, drugs, or medication. [Counsel to confirm the standard, including any zero-tolerance rule a Market requires.]",
      "Treat everyone with respect. Violence, threats, harassment, theft, and discrimination are prohibited. Do not discriminate against any customer based on race, color, national origin, religion, sex, disability, age, or any other characteristic protected by law, or on any other ground listed in the Market Annex.",
      "You may refuse or leave any situation you reasonably believe is unsafe. In an emergency, call 911 first, then tell Pickuply.",
    ],
  },
  {
    id: "privacy",
    heading: "Customer privacy",
    paragraphs: [
      "Use customer information, including names, addresses, access codes, photos, and anything you see at a customer's premises, only to perform the Job.",
      "Do not copy, keep, share, or post that information, contact a customer after the Job except through the Platform, or return to a customer's address for unrelated reasons. This obligation continues after this Agreement ends.",
      "Tell Pickuply promptly if you believe customer information has been lost or exposed. Pickuply may share your first name, photo, vehicle, rating, and Job history with customers as part of operating the Platform.",
    ],
  },
  {
    id: "communications",
    heading: "In-app communications",
    paragraphs: [
      "Communicate with customers through in-app messages. A conversation opens when you are assigned and closes when the Job is completed or cancelled.",
      "Do not use messages to exchange phone numbers or other contact details or to arrange outside payment. The Platform may hide contact details and block certain messages. Pickuply administrators can read conversations and may remove messages for support, safety, disputes, and enforcement of this Agreement.",
      "Pickuply sends account and Job notices in the app and may use email or push notifications. Optional texts, including Job alerts, require your separate consent and are not required to use the Platform. Message and data rates may apply. Reply STOP to opt out of texts. Reply START or UNSTOP to opt back in. Reply HELP for help. Opting out stops texts in every market and does not affect in-app messages, email, or an active Job.",
    ],
  },
  {
    id: "fraud",
    heading: "Fraud and abuse",
    paragraphs: [
      "You may not: submit false information, documents, photos, or receipts; create fake Jobs or collude with others to obtain payments, tips, or incentives; manipulate ratings or reviews; operate more than one driver account or evade a restriction; move a Job arranged on the Platform off the Platform to avoid fees; misuse promotions or the reporting process; or interfere with, scrape, or bypass the security of the Platform.",
      "Pickuply may investigate suspected fraud and hold related earnings while it does, to the extent the law allows.",
    ],
  },
  {
    id: "suspension",
    heading: "Suspension and disciplinary removal",
    paragraphs: [
      "This section applies to action taken because of conduct or risk. It is separate from an ordinary decision to decline an application.",
      "Pickuply may pause your driver access, suspend your account for a set period or indefinitely, or remove you for cause if you materially or repeatedly breach this Agreement, create a safety risk, engage in fraud, theft, harassment, or violence, provide false information, stop meeting legal or eligibility requirements, or if a law enforcement request or court order requires it.",
      "During a suspension you cannot make offers or take new Jobs, and your open offers are closed. If you have already picked up items, the Platform may let you finish that delivery. Pickuply support handles other Jobs in progress. A suspension does not by itself forfeit earnings you have already earned, although the holds described in this Agreement still apply.",
      "Pickuply will tell you the reason for the action unless the law or safety prevents it. You may ask for a review by contacting Pickuply support. [Counsel to set any required notice, response period, and appeal process.] After a suspension or disciplinary removal, Pickuply may prevent the same person or phone number from being used to open a new account for a period allowed by law.",
    ],
  },
  {
    id: "disputes",
    heading: "Dispute resolution",
    paragraphs: [
      "Job problems. Currently, you or the customer may report a problem with a Job in the app from assignment until seven days after completion. A report pauses the Job and holds related payment while Pickuply reviews it. Please cooperate and provide any information you have. Pickuply may resolve the report with no action, a refund, an adjustment, a warning, or a pause of your access.",
      "Disputes with Pickuply. Contact us first at info@pickuplyapp.com. [Counsel to decide whether to require written notice and an informal resolution period.]",
      "[Counsel option, forum: (A) binding individual arbitration, with the provider, rules, location, fees, opt-out, and any exemption for transportation workers addressed by counsel; (B) courts in a named venue; or (C) no forum clause.]",
      "[Counsel option, class actions: (A) a class, collective, and representative action waiver; or (B) no waiver.]",
    ],
  },
  {
    id: "liability",
    heading: "Liability",
    paragraphs: [
      "[Counsel option, limitation of liability: (A) a cap tied to amounts paid to the driver over a set period; (B) a fixed cap; or (C) no cap.]",
      "[Counsel option, indemnity: (A) driver indemnity for claims arising from the driver's services or breach; (B) mutual indemnity; or (C) no indemnity.]",
      "[Counsel option, disclaimers about the Platform.]",
    ],
  },
  {
    id: "termination",
    heading: "Termination",
    paragraphs: [
      "This Agreement starts when you accept it and continues until terminated. You may stop at any time by choosing Stop Driving in your profile or by contacting support. Stopping closes your open offers and leaves your customer account in place. Please finish or hand back any Job in progress first.",
      "Pickuply may end this Agreement as described in the suspension section, or [counsel to decide whether Pickuply may terminate without cause and on what notice].",
      "After termination, Pickuply will pay earnings owed for completed Jobs, subject to the holds and adjustments in this Agreement. Sections on payment, customer privacy, disputes, liability, and anything else that by its nature should continue will survive.",
    ],
  },
  {
    id: "applicable-law",
    heading: "Applicable law",
    paragraphs: [
      "You must comply with all federal, state, and local laws that apply to your services. If a law gives you a right that cannot be waived, or imposes a requirement different from this Agreement, that law controls.",
      "[Counsel option, governing law: (A) the law of one named state; (B) the law of the state where the driver performs services; or (C) no governing-law clause.]",
    ],
  },
  {
    id: "general",
    heading: "Changes and general terms",
    paragraphs: [
      "Pickuply may update this Agreement. We will notify you of a material change where the law requires notice. To the extent the law allows, changes to how the Platform operates, including operational, security, privacy, and policy changes, apply to all drivers without a new acceptance. [Counsel to confirm which changes can take effect by notice alone, the notice period and method, and any change that legally requires explicit acceptance.] Changes do not affect Jobs already booked.",
      "[Counsel to add severability, entire agreement, assignment, notices, waiver, and electronic signature clauses.]",
    ],
  },
  {
    id: "contact",
    heading: "Contact",
    paragraphs: [
      "Email: info@pickuplyapp.com. You can also contact driver support in the app.",
      "Mailing address: Pickuply, 1985 Chattahoochee Dr, Duluth, GA 30097.",
    ],
  },
  {
    id: "market-annex",
    heading: "Annex: Market-specific requirements",
    paragraphs: [
      "Purpose. This Annex lists requirements that apply only in a named Market. They add to the Agreement. If a requirement in this Annex conflicts with the rest of the Agreement, the Annex controls for Jobs in that Market.",
      "Each Market entry will be completed after legal and insurance review and before paid bookings open there. An entry does not mean that any approval has been granted. The entries below are a template.",
      "1. Market and status: [Market name, the area covered, effective date, and whether the Market is pre-launch or open].",
      "2. Services available: [which of pickup and delivery, free-item pickup, store pickup, construction supplier delivery, and junk removal are offered, and any excluded Job types].",
      "3. Eligibility and credentials: [minimum age, accepted licenses, and the credentials Pickuply reviews for this Market].",
      "4. Screening: [required background and driving record checks, disqualifying criteria set by law, and renewal interval].",
      "5. Vehicles: [permitted vehicle types, weight limits, inspections, and markings].",
      "6. Insurance: [required coverage types, minimum limits, and acceptable proof].",
      "7. Permits and carrier authority: [motor carrier, household goods, waste hauling, and local permits, and who must hold them].",
      "8. Waste and disposal: [local hauling restrictions, approved facilities, restricted materials, and receipt requirements].",
      "9. Conduct and required policies: [any mandated intoxication, nondiscrimination, or safety policies and how to report violations].",
      "10. Pay, pricing, and documents: [any minimum pay or cancellation pay rules, required estimates or contracts, claim procedures, and tax handling].",
      "11. Deactivation and records: [any required notice or appeal rights and record retention periods].",
    ],
  },
];
