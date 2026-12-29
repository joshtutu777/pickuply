# Texas compliance checklist

> **Preliminary research only. This is not legal advice and not clearance to operate in Texas.** Prepared December 29, 2026 from public sources for review by independent counsel and an insurance adviser. "Likely applicability" is a starting point for that review. Laws and pending rules change, so confirm each source before relying on it. Do not record a market clearance on the basis of this document.

## What was reviewed

Pickuply arranges four services: peer-to-peer pickup and delivery, free-item pickup, store pickup (including construction store deliveries from retailers such as Home Depot, Lowe's, and lumber yards), and junk removal (including move-out and eviction cleanouts). Drivers offer light load or full service, and full service can involve a helper. Vehicles range from cars to box trucks and trailers. The customer pays the offer plus a 5% Service fee, and Pickuply deducts a 15% commission from the driver.

The Dallas market covers 90 ZIP codes, including cities outside Dallas city limits. It is closed and locked (`docs/MULTI_MARKET.md`). Platform facts below come from schema `0189`. The operator's legal entity and state of formation are unknown.

## Threshold question: which services fall under which regime?

| Service | Ch. 2402 delivery network | TxDMV household goods | Waste rules and sales tax |
| --- | --- | --- | --- |
| Store and construction store pickup | Most likely to be covered | Possible when the customer arranges it | Unlikely if transport only |
| Peer-to-peer delivery | Unclear | Most likely to be covered | Unlikely if transport only |
| Free-item pickup | Unclear | Possible | Unlikely if transport only |
| Junk removal | Unlikely | Unlikely, but ask about mixed jobs | Likely |

[Ch. 2402](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm) defines a delivery network company as one that arranges delivery of "food, beverages, or consumer goods from a restaurant or retail establishment." "Digitally prearranged delivery" is broader: transport of goods to a delivery customer through that company's network. Section 2402.002 says such companies and logged-in delivery persons are not motor carriers. **Ask counsel first:** if one service makes Pickuply a delivery network company, do the chapter's duties and its motor carrier exclusion reach all services?

## 1. Collecting applications

- [ ] **Foreign entity registration**
  - Likely applicability: Possible once Pickuply transacts business in Texas, if the operator is an entity formed elsewhere. The fee for a foreign LLC is $750, a Texas registered agent is needed, and late fees apply after 90 days. TDLR's proposed rules describe a delivery network company as one "authorized to do business in this state."
  - Source: [Texas Secretary of State](https://www.sos.texas.gov/business/register-a-non-texas-business), [Form 304 instructions](https://www.sos.texas.gov/business/form-304-instructions)
  - Question for counsel: Does recruiting drivers, or only taking paid bookings, count as transacting business, and must registration come before a TDLR application?

- [ ] **Recruiting and earnings claims**
  - Likely applicability: Likely. The FTC treats misleading gig earnings claims as deceptive, and the Texas DTPA bars deceptive trade practices. `/drive` says "You see your exact earnings before you accept any job," but an admin can assign a driver directly and refunds can reduce earnings.
  - Source: [FTC gig work policy statement](https://www.ftc.gov/legal-library/browse/policy-statement-enforcement-related-gig-work), [Bus. & Com. Code 17.46](https://law.justia.com/codes/texas/business-commerce-code/title-2/chapter-17/subchapter-e/section-17-46/)
  - Question for counsel: What must pre-launch ads say about timing, availability of work, commission, and expenses?

- [ ] **Age and application data**
  - Likely applicability: Likely if ch. 2402 applies. Section 2402.132 requires confirming the person is at least 18 and holds a valid driver's license. The application does not appear to collect age.
  - Source: [Occ. Code 2402.132](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm)
  - Question for counsel: Is reviewing the date of birth on the license enough, and what proof should be kept?

- [ ] **Text messages to applicants and drivers (TCPA and Texas SB 140)**
  - Likely applicability: Likely once texting is on. Federal rules require consent and honoring revocation within 10 business days. The standard reply words include "revoke" and "opt out," which `lib/sms/opt-out.ts` recognizes. SB 140 extended Texas telephone solicitation rules to texts and added DTPA remedies. AG Opinion KP-0540 (Nov. 23, 2026) treats texts sent through an ad-based telephone service with consent as outside the ch. 302 definition. Promotional campaigns use 8 a.m. to 9 p.m. in each recipient's time zone, and a driver in more than one market is texted only when every zone is open. The stricter Texas 9 a.m. to 9 p.m. window, with noon on Sunday, is not modeled. Federal solicitation hours are 8 a.m. to 9 p.m. local time, and Texas 301.051 uses 9 a.m. to 9 p.m. (noon on Sunday) for covered calls.
  - Source: [47 CFR 64.1200](https://www.ecfr.gov/current/title-47/section-64.1200), [SB 140](https://capitol.texas.gov/tlodocs/89R/billtext/html/SB00140F.htm), [KP-0540](https://www.texasattorneygeneral.gov/sites/default/files/opinion-files/opinion/2026/kp-0540.pdf), [Bus. & Com. Code ch. 301](https://statutes.capitol.texas.gov/Docs/BC/htm/BC.301.htm)
  - Question for counsel: Which driver and customer texts are solicitations, does current consent language satisfy federal law and KP-0540, and must sending hours follow the stricter Texas window?

## 2. Reviewing documents

- [ ] **Criminal background and driving record checks**
  - Likely applicability: Likely required if ch. 2402 applies. Before authorizing access, the company must run a local, state, and national criminal check using a commercial multistate database and the national sex offender website, and review the driving record. Disqualifiers include listed convictions in the past seven years (such as DWI, fraud, theft, violence) and, in the past three years, more than four moving violations or certain driving offenses. Pickuply runs no checks today.
  - Source: [Occ. Code 2402.132](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm)
  - Question for counsel: Which drivers need checks, how often should they be repeated, and do helpers need them?

- [ ] **FCRA and Texas consumer reporting limits**
  - Likely applicability: Likely if a screening vendor is used. Expect a standalone disclosure, written authorization, and pre-adverse and adverse action notices. A 1998 FTC staff letter applied these duties to contractor drivers. Texas 20.05 limits reporting of records older than seven years.
  - Source: [FTC background check guide](https://search.ftc.gov/system/files/documents/plain-language/pdf-0142-background-checks-what-employers-need-know.pdf), [FTC staff letter (Allison)](https://consumerlawlibrary.org/staff-letters/fcra-13a4548288/), [Bus. & Com. Code 20.05](https://law.justia.com/codes/texas/business-commerce-code/title-2/chapter-20/subchapter-c/section-20-05/)
  - Question for counsel: What screening forms and adverse action process are needed, and how do the two seven-year periods interact?

- [ ] **Driver auto insurance**
  - Likely applicability: Likely a practical concern for every service. TDI says most personal auto policies do not cover paid delivery. The Dallas setup asks an admin to confirm commercial delivery and area coverage, with no minimum limits.
  - Source: [TDI on delivery insurance](https://tdi.texas.gov/tips/delivering-packages-what-to-know-about-auto-insurance.html)
  - Question for counsel and insurance adviser: Which coverage and limits should drivers carry for each service and vehicle, and what document proves it?

- [ ] **Protection of sensitive personal information**
  - Likely applicability: Likely. Businesses must reasonably protect sensitive personal information, such as a name with a driver's license number, and destroy it securely. After a breach, notify individuals within 60 days and the Attorney General within 30 days if at least 250 Texans are affected.
  - Source: [Bus. & Com. Code ch. 521](https://statutes.capitol.texas.gov/Docs/BC/htm/BC.521.htm)
  - Question for counsel: Are current access controls, deletion, and breach response adequate, and should license images be kept at all?

## 3. Approving drivers

- [ ] **TDLR delivery network company permit**
  - Likely applicability: Likely if any service is covered. HB 4215 took effect September 1, 2025. TDLR's 2025 notice addressed companies already operating. Proposed rules published December 4, 2026 set a $5,250 initial fee and $3,750 renewal, with adoption no earlier than January 3, 2027. TDLR's application page has shown a $10,500 fee.
  - Source: [Occ. Code 2402.051](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm), [TDLR application page](https://www.tdlr.texas.gov/tnc/apply.htm), [proposed rules](https://www.tdlr.texas.gov/news/rulemaking/2026/11/20/summary-of-proposed-rule-changes-and-request-for-comments-and-information-4/), [2025 notice](https://www.tdlr.texas.gov/news/2025/08/12/hb-4215-delivery-network-companies-currently-operating-in-texas-may-continue-operations-after-september-1-2025/)
  - Question for counsel: Does Pickuply need a permit, at which stage, and what do the final rules require?

- [ ] **Independent contractor status**
  - Likely applicability: Likely relevant. For unemployment tax, 40 TAC 815.134 requires that all nine conditions hold in contract and in fact, including freedom over where and when to work, no control of methods, and no mandatory training. The platform must take requests only through its digital network. Section 2402.134 is a separate safe harbor that bars prescribing a territory and requires a written contractor agreement. Points to review: per-market authorization, the training checklist step, required steps and photos, minimum prices, and admin assignment.
  - Source: [40 TAC 815.134](https://www.law.cornell.edu/regulations/texas/40-Tex-Admin-Code-SS-815-134), [TWC guidance](https://www.twc.texas.gov/sites/default/files/ogc/mtg24/commission-meeting-material-091124-item2-ui-tax-letter-03-24-twc.pdf), [Occ. Code 2402.134](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm)
  - Question for counsel: Which of these practices put contractor status at risk under Texas and federal tests?

- [ ] **Required driver policies**
  - Likely applicability: Likely if ch. 2402 applies. The company needs a policy barring any amount of intoxication, with a posted notice and a way to complain, and a nondiscrimination policy that includes geographical location or destination. It must restrict access at law enforcement's request or on a court order.
  - Source: [Occ. Code 2402.131 to 2402.133](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm)
  - Question for counsel: How should the location rule be reconciled with drivers choosing their own jobs and coverage areas?

## 4. Authorizing work

- [ ] **Timing of access**
  - Likely applicability: Likely if ch. 2402 applies, because checks must come before access "as a delivery person." In the existing market, applicants can browse the feed before approval. Dallas requires reviewed credentials before work.
  - Source: [Occ. Code 2402.132(a)](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm)
  - Question for counsel: Does browsing a job feed, or any other pre-approval screen, count as access?

- [ ] **Statutory and platform insurance**
  - Likely applicability: Unclear. Section 2402.101 and Insurance Code ch. 1954 refer to transportation network companies, and TDI guidance treats ch. 1954 as covering rideshare. TDLR's application page has said delivery companies also need ch. 1954 proof, while proposed rule 95.23 listed no insurance item. No Pickuply policy is known.
  - Source: [Ins. Code ch. 1954](https://statutes.capitol.texas.gov/docs/IN/htm/IN.1954.htm), [TDI checklist](https://www.tdi.texas.gov/COMMERCIAL/pcckautp.html), [TDLR application page](https://www.tdlr.texas.gov/tnc/apply.htm)
  - Question for counsel and insurance adviser: Is any coverage legally required of Pickuply, and what auto, general liability, cargo, and injury coverage should Pickuply carry regardless?

- [ ] **TxDMV household goods movers**
  - Likely applicability: Possible for peer-to-peer and free-item moves, and for store deliveries the customer arranges. Movers must register regardless of vehicle size. Listed minimums for lighter vehicles are $300,000 liability and $5,000 cargo per vehicle ($10,000 aggregate), and a maximum-charge tariff is filed. The exclusion for retail deliveries covers transport arranged by the retailer. TxDMV warned app-based movers in 2015.
  - Source: [Transp. Code ch. 643](https://statutes.capitol.texas.gov/Docs/TN/htm/TN.643.htm), [TxDMV registration](https://www.txdmv.gov/motor-carriers/txdmv-number), [43 TAC ch. 218](https://www.txdmv.gov/sites/default/files/body-files/Chapter-218-Adopt-2024.pdf), [2015 report](https://www.texastribune.org/2015/12/08/uber-style-moving-companies-draw-attention-texas-d/)
  - Question for counsel: Which jobs are household goods moves, must each driver register, and does 2402.002 displace this?

- [ ] **TxDMV motor carriers and brokers**
  - Likely applicability: Unlikely for ordinary vehicles. General registration starts above 26,000 pounds, which could matter for a heavy truck and trailer. A person who offers or negotiates transport by another's motor carrier may be a broker needing a $10,000 bond.
  - Source: [TxDMV registration](https://www.txdmv.gov/motor-carriers/txdmv-number), [Transp. Code ch. 646](https://statutes.capitol.texas.gov/Docs/TN/htm/TN.646.htm)
  - Question for counsel: Is Pickuply a broker for any service, and should heavy combinations be excluded?

- [ ] **Dallas solid waste franchise**
  - Likely applicability: Possible for junk removal. The code reaches anyone who operates, "or causes or permits the operation of," a collection service. A defense covers hauling without a route or bins, incidental to one's own operations, and gives residential junk removal as an example. Franchised haulers pay at least 6% of gross receipts. Other cities in the market have their own rules.
  - Source: [Dallas City Code ch. 18](https://codelibrary.amlegal.com/codes/dallas/latest/dallas_tx/0-0-0-143365), [City of Dallas franchise page](https://dallascityhall.com/departments/sanitation/Pages/solidwastefranchise.aspx)
  - Question for counsel: Does the defense cover drivers and Pickuply, including cleanouts and commercial customers, and which other cities in the 90 ZIPs need review?

- [ ] **State waste and load rules**
  - Likely applicability: Likely for junk removal. Dumping outside an approved site is an offense with higher penalties for a commercial purpose. Most scrap tire transporters must register with TCEQ, and the request form offers a tires option. Loose loads must be contained.
  - Source: [Health & Safety Code ch. 365](https://statutes.capitol.texas.gov/Docs/HS/htm/HS.365.htm), [TCEQ tire transporters](https://www.tceq.texas.gov/permitting/waste_permits/tires/tires-transport), [Transp. Code ch. 725](https://statutes.capitol.texas.gov/Docs/TN/htm/TN.725.htm)
  - Question for counsel: Should tires, appliances, or other items be excluded, and what disposal proof reduces Pickuply's exposure?

## 5. Opening customer requests

- [ ] **Local regulation**
  - Likely applicability: Depends on the service. Section 2402.003 preempts local regulation of delivery network companies. Services outside that chapter may face city rules.
  - Source: [Occ. Code 2402.003](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm)
  - Question for counsel: Which city permits or rules apply to services outside ch. 2402?

- [ ] **Consumer privacy (TDPSA)**
  - Likely applicability: Probably limited. SBA small businesses are exempt except that they need consent before selling sensitive data, which includes precise geolocation. The act excludes people acting in a commercial context. Separately, 2402.153 limits disclosure of delivery customer information. Migration `0190` removes driver access to customer phone and email and ends address access 24 hours after completion; counsel should confirm that is sufficient.
  - Source: [Bus. & Com. Code ch. 541](https://statutes.capitol.texas.gov/Docs/BC/htm/BC.541.htm), [Occ. Code 2402.153](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm)
  - Question for counsel: Does the small business exemption apply, could any advertising or analytics sharing be a sale, and what consent covers sharing with drivers?

- [ ] **Household goods advertising, proposals, and claims**
  - Likely applicability: Applies only to jobs that are household goods moves. Rules require the TxDMV number in advertising, a written proposal before loading, 90 days for the customer to file a claim, and set response times. Pickuply's in-app damage window is 48 hours.
  - Source: [43 TAC 218.52](https://www.law.cornell.edu/regulations/texas/43-Tex-Admin-Code-SS-218-52), [218.56](https://regulations.justia.com/states/texas/title-43/part-10/chapter-218/subchapter-e/section-218-56/), [218.61](https://www.law.cornell.edu/regulations/texas/43-Tex-Admin-Code-SS-218-61)
  - Question for counsel: If these apply, what must the booking flow and terms change?

- [ ] **Customer-facing claims**
  - Likely applicability: Likely. Checkout says "Your Payment Is Protected." Some app copy still describes the old fee, and the $250 damage figure in the product spec is not implemented.
  - Source: [Bus. & Com. Code 17.46](https://law.justia.com/codes/texas/business-commerce-code/title-2/chapter-17/subchapter-e/section-17-46/)
  - Question for counsel: Which claims about payment protection, damage, screening, and fees need to change?

## 6. Accepting paid bookings

- [ ] **Sales tax on junk removal and delivery**
  - Likely applicability: Likely taxable for junk removal as a waste removal service. Transport by a third party that does not sell the goods is generally not taxable. Pickuply collects no tax, and checkout has no place for it.
  - Source: [Comptroller publication 96-259](https://comptroller.texas.gov/taxes/publications/96-259.php), [34 TAC 3.303](https://regulations.justia.com/states/texas/title-34/part-1/chapter-3/subchapter-o/section-3-303/)
  - Question for counsel or a tax adviser: Is tax due on the offer, the Service fee, disposal costs, and tips, and how are mixed jobs treated?

- [ ] **Marketplace provider collection**
  - Likely applicability: Possible. A marketplace provider that processes payment for taxable services generally collects the tax. The $500,000 safe harbor is only for remote sellers not otherwise engaged in business in Texas.
  - Source: [Comptroller marketplace guidance](https://comptroller.texas.gov/taxes/sales/marketplace-providers-sellers.php)
  - Question for counsel or a tax adviser: Is Pickuply a marketplace provider or the seller, and does it have Texas nexus from the start?

- [ ] **Franchise tax and driver tax forms**
  - Likely applicability: Likely for an entity doing business in Texas. For 2026 reports, no tax is due at or below $2.65 million, but an information report is still required. Federally, the 1099-NEC threshold is $2,000 for 2026 payments.
  - Source: [Comptroller franchise tax](https://comptroller.texas.gov/taxes/franchise/), [IRS 1099 guidance](https://www.irs.gov/businesses/small-businesses-self-employed/am-i-required-to-file-a-form-1099-or-other-information-return)
  - Question for a tax adviser: Which filings apply, and who reports driver payouts, including payments recorded outside Stripe?

- [ ] **Record retention**
  - Likely applicability: Likely. Ch. 2402 requires two years for compliance records and intoxication complaints, household goods claims are kept two years, and marketplace sales records at least four. Pickuply deletes photos and documents 90 days after account deletion (later after a dispute), and Stop Driving clears license, insurance, and signature fields.
  - Source: [Occ. Code 2402.131 and 2402.151](https://statutes.capitol.texas.gov/Docs/OC/htm/OC.2402.htm), [43 TAC 218.61](https://www.law.cornell.edu/regulations/texas/43-Tex-Admin-Code-SS-218-61), [Comptroller marketplace guidance](https://comptroller.texas.gov/taxes/sales/marketplace-providers-sellers.php)
  - Question for counsel: What retention schedule should apply to each record type, including screening results and text consent?

## Template for future states

Copy this for each new state. Mark it preliminary and record the research date.

**Scope:** operator entity, cities and ZIP codes, services offered, vehicle types, research date.

For each item record: topic, likely applicability, official source link, question for counsel, owner, and status.

| Stage | Topics to check |
| --- | --- |
| Collecting applications | Foreign registration; recruiting and earnings claims; minimum age; text and call consent |
| Reviewing documents | Required background and driving checks; FCRA and state screening or fair-chance laws; driver insurance; data security and breach notice |
| Approving drivers | Delivery platform permit; contractor classification tests; required policies |
| Authorizing work | When access begins; platform insurance; intrastate carrier, mover, and broker rules; city waste franchises; state waste rules |
| Opening customer requests | Local permits and preemption; consumer privacy; mover disclosures and claims; consumer protection claims |
| Accepting paid bookings | Tax on each service and fee; marketplace facilitator rules; state business taxes and information returns; retention schedule |

**Sign-off:** reviewer name, role, date, services and area covered, conditions, and next review date. Carry approved requirements into the market annex of the Driver Agreement and a jurisdiction supplement to the Customer Terms.
