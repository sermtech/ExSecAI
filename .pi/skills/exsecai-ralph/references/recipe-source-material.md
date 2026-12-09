# Recipe source material (research corpus)

Sourced framework material for building PRD-mode / goal-mode recipes across many
domains. This is the REFERENCE corpus, not the recipes themselves -- curated
recipes live in `recipes.md`. Each entry gives the load-bearing framework, the
rule/formula that DEFINES the DONE gate, source URLs, and a provenance tag
(documented-and-fetched = a page was read; documented = search-summarized from
named expert sources; inferred = our structuring, not a source claim).

Researched 2026-07-xx via four parallel web-research passes. Where a subagent
summarized secondary sources rather than deep-fetching each page, treat exact
wording as close-paraphrase except quoted phrases.

## GLOBAL TRUTHFULNESS + SAFETY

- Creative/quality ("is it good", voice, impact) is NOT machine-verifiable ->
  every creative recipe ends at a HUMAN judgment gate.
- Legal / medical / financial recipes are DECISION-SUPPORT / PREPARATION only,
  NOT advice. Each MUST terminate at a licensed professional or official
  self-help resource and carry its verbatim disclaimer (recorded below).
- "Make money" recipes output a PLAN/ASSET, never income. Headline numbers from
  Hormozi/Walker are self-reported and survivorship-biased; independent base
  rates are sobering (e.g. a 2020 Upwork study: ~1 in 800 freelancers clears
  $1,000/month; ~3% median newsletter free->paid conversion). The market is the
  judge; the terminal gate is a human go/no-go.
- Children's materials: teacher/parent review before use; developmental
  appropriateness + safety.

---

# Cluster 1 -- Creative & media production

### write-book (fiction)
- Frameworks: **Snowflake Method** (Randy Ingermanson) + **Save the Cat! 15-beat sheet** (Blake Snyder).
- Load-bearing rules: Snowflake expands a <15-word logline -> 5-sentence summary ("three disasters plus an ending") -> character sheets -> 1-page synopsis -> 4-page synopsis -> ~100-scene spreadsheet (POV column) -> draft. Save-the-Cat 15 beats in order (Opening Image, Theme Stated, Set-Up, Catalyst, Debate, Break into Two, B Story, Fun and Games, Midpoint ~50%, Bad Guys Close In, All Is Lost ~75% "whiff of death", Dark Night of the Soul, Break into Three, Finale, Final Image); novelists map beats to % of word count.
- URLs: https://www.advancedfictionwriting.com/articles/snowflake-method/ (fetched) ; https://savethecat.com/beat-sheets ; https://reedsy.com/blog/guide/story-structure/save-the-cat-beat-sheet/ ; https://kindlepreneur.com/save-the-cat-beat-sheet/
- Provenance: Snowflake documented-and-fetched; Save-the-Cat documented (beats cross-verified 3 sources). Swap-ins (Hero's Journey, Story Grid, three-act) inferred.
- Gate: US-REVIEW is HUMAN (voice/impact).

### write-nonfiction-book
- Frameworks: **Single Big Idea / thesis-stack**, **one-idea-per-chapter** (Hook/Concept/Proof/How/Bridge), **Bernoff fat-outline** 5-element chapter blueprint.
- Load-bearing rules: introduce the framework early, one chapter per framework element, each chapter a self-contained mini-argument teaching ONE concept + proof + action; big idea apparent in opening pages; 5-15 chapters.
- URLs: https://blog.chapter.pub/nonfiction-book-outline/ ; https://scribemedia.com/book-outline-template/ ; https://medium.com/@tuckermax/the-simple-way-to-outline-your-non-fiction-book-with-template-212ddb710737 ; https://bernoff.com/blog/parts-chapters-sections-and-subsections-how-to-organize-your-nonfiction-book
- Provenance: documented (search-summarized). Gate: HUMAN (persuades? voice?).

### write-article
- Frameworks: **Inverted pyramid** (how-to/news), **WSJ nut-graf model** (investigative/feature), **hourglass / Five Boxes** (narrative/data).
- Load-bearing rules: inverted pyramid = most essential first, 5 Ws in a ~25-35 word lede, "cut from the bottom"; nut graf answers "why are we telling this story" within first ~6 paragraphs; investigative pieces must NOT bury the conclusion in para 1; textstat Flesch >= 60 general audience.
- URLs: https://owl.purdue.edu/owl/subject_specific_writing/journalism_and_journalistic_writing/the_inverted_pyramid.html ; https://ajh.rodrigozamith.com/creating-journalistic-content/leads-and-nut-grafs/ ; https://spcollege.libguides.com/news/articleformat
- Provenance: documented-and-fetched (Purdue OWL) + documented. Gate: HUMAN (fairness/accuracy).

### edit-youtube-longform
- Framework: **3-phase hook** (pattern interrupt 0-5s / payoff promise by 15s / commitment hook by 30s) + **retention-graph editing** (top creators ~19 cuts in first 30s; pattern interrupt every 10-15s early, widen after; mid-video re-hooks at each transition for >10min).
- Load-bearing rule (quote): "the effective deadline for a hook is not 30 seconds. It is 15." Tooling: PySceneDetect (cut timing/count), ffprobe (duration), OCR (on-screen text), transcript.
- URLs: https://prepublish.ai/guides/first-30-seconds ; https://1of10.com/blog/how-to-hook-viewers-in-the-first-30-seconds-of-a-youtube-video/ ; https://air.io/en/youtube-hacks/advanced-retention-editing-cutting-patterns-that-keep-viewers-past-minute-8 ; https://www.opus.pro/blog/youtube-retention-graphs-explained
- Provenance: documented (search-summarized). Gate: HUMAN (feel/watchability). NOTE: gates depend on scene-detector/ffprobe/OCR; degrade a missing check to llm-judge paired with a surviving hard gate.

### edit-shortform-video (Reel/TikTok/Short)
- Framework: **Hook (0-3s, triple-channel: on-screen text + spoken + pattern interrupt) -> Body (prove the promise) -> CTA**, cap 15-35s, **rewatch loop** (last 0.5s ~= frame 1).
- Load-bearing facts: "71% decide within first three seconds"; TikTok 3-second view-rate is the hook KPI (<30% = failed); target 70%+ watch-through; 4-part variant Hook/Problem/Solution/CTA ("battle-tested across 118,584+ viral videos", OpusClip).
- URLs: https://cloudixdigital.com/the-hook-body-cta-blueprint-10-short-form-video-scripts-to-master-social-search-and-conversions/ ; https://scriptstorm.ai/blog/how-to-write-viral-tiktok-scripts-2025-1760590247262 ; https://virvid.ai/blog/ai-shorts-script-hook-ultimate-guide-2026
- Provenance: documented. Engine: GOAL for a single clip; PRD for a batch/series. Gate: HUMAN (grabs in <1s?).

### produce-podcast-episode
- Framework: **Cold Open (<=45s, stakes, NOT a welcome) -> Intro (<=90s) -> 2-4 body segments (transition lines) -> Outro (recap + CTA + tease)**. Interview: start guest "mid-story"; outline = "safety net, not a cage". Solo: tightest structure. 20-40 min = highest completion (Spotify 2022).
- URLs: https://riverside.com/blog/podcast-structure ; https://podcastingauthority.com/podcast-episode-structure.html ; https://www.podcastprimer.com/blog/how-to-structure-podcast-episodes-complete-guide ; https://www.buzzsprout.com/blog/podcast-structure
- Provenance: documented. Gate: HUMAN.

---

# Cluster 2 -- Money / sales / marketing (plans/assets, not income)

### grand-slam-offer (Hormozi $100M Offers)
- Framework: **Value Equation = (Dream Outcome x Perceived Likelihood of Achievement) / (Time Delay x Effort & Sacrifice)**. Numerator up, denominator down; the denominator (time/effort) is the higher-leverage half. Add a named risk-reversal guarantee.
- Quote: "How to Make Offers So Good People Feel Stupid Saying No." Supplement industry (~$123B) ~2x health clubs (~$62B) for the same goals -> perceived cost matters.
- URLs: https://www.gregfaxon.com/blog/100m-offers-summary ; https://creatoreconomy.so/p/the-value-equation-for-irresistible-products ; https://www.scalabl.com/literature/100m-offers/
- Provenance: documented-and-fetched (framework); market-size figures are Hormozi's own citations. Gate: HUMAN (can you honor the guarantee? will the market pay?).

### core-four-lead-engine (Hormozi $100M Leads)
- Framework: **Core Four = Warm Outreach, Content, Cold Outreach, Paid Ads** (2x2 warm/cold x 1-to-1/1-to-many); sequence warm+content -> cold -> paid once offer proven. **ACA** warm script = Acknowledge, Compliment, Ask. **Rule of 100** (daily: 100 outreaches OR 100 min content OR $100 ads). Lead magnet = complete solution to ONE narrow problem, free for contact info, reveals the second problem the core offer solves.
- URLs: https://www.shortform.com/blog/100m-leads-alex-hormozi/ ; https://www.gregfaxon.com/blog/100m-leads-summary ; https://www.scalabl.com/literature/100m-leads/
- Provenance: documented-and-fetched. Reality gate: warm outreach needs an existing network; cold-start is harder.

### meddic-spin-sales-playbook
- Frameworks: **MEDDIC** = Metrics, Economic Buyer, Decision Criteria, Decision Process, Identify Pain, Champion (created 1996 at PTC; took PTC $300M->$1B in 4 yrs; Champion most predictive; MEDDPICC adds Paper Process + Competition). **SPIN** = Situation, Problem, Implication, Need-payoff (Rackham; 12-yr Huthwaite study of 35,000+ calls; top reps ask ~4x more Implication questions; ask Situation questions sparingly).
- Cold-email base rates (independently measured): 4-7 touches over 14-21 days; avg reply ~3.43% (Instantly 2026, 7.5-16.5M emails); 5-10% solid, 15%+ elite; 50-125 word emails ~50% higher reply; Belkins 0.45% by replies/total-sent (methodology caveat).
- URLs: https://www.atlassian.com/blog/project-management/meddic-sales-methodology ; https://meddicc.com/meddpicc-sales-methodology-and-process ; https://blog.hubspot.com/sales/spin-selling-the-ultimate-guide ; https://www.highspot.com/blog/spin-selling/ ; https://instantly.ai/cold-email-benchmark-report-2026 ; https://belkins.io/blog/cold-email-response-rates
- Provenance: documented-and-fetched; MOST empirically validated frameworks in this corpus. Gate: HUMAN owns legality (CAN-SPAM/GDPR) + tone; base rates are expectations, not deliverables.

### plf-launch (Jeff Walker Product Launch Formula)
- Framework: **Pre-Pre-Launch -> Pre-Launch (Sideways Sales Letter = PLC1 Opportunity / PLC2 Transformation / PLC3 + Sales Video, over 6-10 days) -> Open Cart (5-7 days escalating scarcity) -> Cart Close -> Post-Launch**. PS path = Problem->Solution->Problem. Triggers: authority/reciprocity/social-proof/community pre-launch, scarcity at open cart.
- Facts: "make HALF their sales on the last day of Open Cart"; open-cart cadence day1=2 emails, day5=3. Paid-newsletter conversion reality ~3% median (2-5% band; ~1 in 5 clear 5%); Substack claims 5-10% (aspirational); creator keeps ~84-86 cents/$ after Substack 10% + Stripe ~2.9%+$0.30.
- URLs: https://jeffwalker.com/product-launch-process/ (fetched) ; https://www.productlaunchclass.com/sideways-sales-letter/ ; https://simonowens.substack.com/p/whats-a-realistic-conversion-rate ; https://www.yana-g-y.com/p/substack-free-to-paid-conversion-rate
- Provenance: structure documented-and-fetched; "$1B in sales"/"half on last day" are Walker's self-reported claims; newsletter conversion bands are crowd-sourced (more reliable than platform claim). Gate: US-08 financial model must reconcile at HONEST conversion (2-3% newsletter, 1-2% cold funnel) or human flags NO-GO.

### (runners-up) productized-service (VideoHusky ~$1.2M/yr, Match Artist ~$896K/yr public dashboards; https://www.manyrequests.com/blog/productized-service-guide) ; AIDA/TOFU-MOFU-BOFU funnel (2.35% avg end-to-end, MQL->SQL biggest leak ~13%; https://firstpagesage.com/seo-blog/sales-funnel-conversion-rate-benchmarks-2025-report/).
- Freelancer base rates: https://www.upwork.com/resources/freelancing-stats (36% full-time; median $85K) ; https://www.demandsage.com/upwork-statistics/ (1-in-800 >$1K/mo, 2020 Upwork study; 55% earn <$50K).

---

# Cluster 3 -- Legal / medical / financial (DECISION-SUPPORT ONLY; human/professional gate MANDATORY)

### pro-se-civil-case-prep
- Framework: **FRCP 8(a)** three required elements of a claim: (1) grounds for jurisdiction, (2) short-plain statement showing entitlement to relief, (3) demand for relief. **Twombly/Iqbal** plausibility (facts, not conclusions). Filing package = complaint + civil cover sheet + summons (one/defendant) + fee or IFP. **FRCP 4**: 90-day service limit, may NOT self-serve, server 18+ non-party, USM-285 for Marshal if IFP; **FRCP 12(a)** 21-day answer (60 if waiver).
- Binding fact: clerks "cannot give you any legal advice... cannot tell you if your paperwork is filled out correctly" -> mandatory human gate.
- URLs: https://www.law.cornell.edu/rules/frcp/rule_8 ; https://www.ilnd.uscourts.gov/_assets/_documents/_forms/_ProSe/forms/Pro%20Se%20Help%20Packet-English.pdf ; https://www.nced.uscourts.gov/pdfs/proseguide.pdf
- Provenance: documented-and-fetched (federal defaults; state/local rules DIFFER). DISCLAIMER (verbatim): "This is general legal information, not legal advice. Court rules, required forms, and deadlines vary significantly by jurisdiction. Verify everything against your court's local rules and consult a licensed attorney or your court's self-help center before filing. A script can check that sections and forms are present; it cannot certify that your complaint states a valid legal claim, that jurisdiction is proper, or that your case is winnable."

### hearing-trial-prep-notebook (downstream of case-prep)
- Framework: case theory + **element-by-element proof plan** (every legal element -> >=1 evidence entry or flagged gap); witness list; exhibit list (each exhibit -> sponsoring witness); **impeachment index** (deposition usable to impeach if deponent is a party, contradicts at trial, or is unavailable). Discovery tools: interrogatories, requests for production, requests for admission (deemed admitted if not answered in 30 days), depositions.
- URLs: https://www.casd.uscourts.gov/judges/berg/docs/Discovery%20Guidelines%20for%20Pro%20Se%20Litigants.pdf ; https://blog.trialbase.com/discovery-process-in-litigation-step-by-step-guide/ ; https://ohr.dc.gov/sites/default/files/dc/sites/ohr/32_Discovery%20Commission%20Pro%20Se%20Guide_FINAL.pdf
- Provenance: documented-and-fetched. Same legal disclaimer + attorney/self-help gate.

### ebm-literature-review (PICO -> PRISMA -> GRADE)
- Frameworks: **PICO** (Population, Intervention, Comparison, Outcome) pre-registered protocol; **PRISMA** 27-item checklist + 4-phase flow (counts reconcile); **GRADE** certainty = High/Moderate/Low/Very low (RCT starts High, observational Low; 5 downgrade domains = risk of bias, inconsistency, indirectness, imprecision, publication bias; can't rate below Very low).
- URLs: https://pubrica.com/academy/physician-writing/how-to-conduct-pico-based-clinical-literature-review/ ; https://medinstitute.com/blog/the-role-of-prisma-in-evidence-based-medicine/ ; https://training.cochrane.org/handbook/current/chapter-14 ; https://www.cdc.gov/acip-grade-handbook/hcp/chapter-7-grade-criteria-determining-certainty-of-evidence/index.html
- Provenance: documented-and-fetched. DISCLAIMER (verbatim): "This is evidence-based literature analysis for use with or by a licensed clinician. It is NOT medical advice, diagnosis, or treatment guidance for a layperson. It produces no dosing or treatment recommendations. A script can verify PICO fields, PRISMA count reconciliation, and that all GRADE domains were assessed; it cannot verify clinical correctness or that any conclusion applies to a specific patient. Clinical decisions rest with a licensed clinician."

### differential-diagnosis-support (VINDICATE)
- Framework: **VINDICATE** = Vascular, Infectious, Neoplastic, Degenerative, Iatrogenic/Intoxication, Congenital, Autoimmune, Traumatic, Endocrine/metabolic. Steps: problem representation (semantic qualifiers) -> broad differential (all 9 categories) -> can't-miss list -> illness-script match (supporting/refuting) -> rank + premature-closure guard (no can't-miss silently dropped).
- Quote: "Failure to consider these other diagnoses means that the clinician may have prematurely closed the script evaluation process."
- URLs: https://usmle-rx.com/vindicate-mnemonic-the-universal-mnemonic-for-differential-diagnosis/ ; https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7856771/ ; https://arxiv.org/pdf/2503.06099
- Provenance: documented-and-fetched. Same medical disclaimer; clinician makes the diagnosis.

### company-financial-analysis-valuation
- Framework: **CFA six-step** (define objective, collect, process, analyze, conclude/report, follow up). Ratio analysis (liquidity/solvency/profitability/activity, each recomputable from cited line items). **DCF** = project FCF, discount at **WACC**, terminal value (perpetuity growth or exit multiple), equity bridge = EV - net debt (+/- minority/preferred/equity-method) / diluted shares (treasury-stock method); sensitivity -> range not point. **Comps**: 4-6 in-sector peers, EV/EBITDA default (EV/Revenue for pre-profit, P/E for financials), "common mistake is comparing across sectors". Triangulate -> football field.
- URLs: https://analystprep.com/cfa-level-1-exam/financial-reporting-and-analysis/financial-statement-analysis-steps/ ; https://www.cfainstitute.org/insights/professional-learning/refresher-readings/2026/integration-financial-statement-analysis-techniques ; https://ryanoconnellfinance.com/dcf-valuation-multiples/
- Provenance: documented-and-fetched (strongest arithmetic checkability). DISCLAIMER (verbatim): "This is educational financial analysis, not personalized investment advice. A script can verify each ratio matches its formula, the DCF discounts at WACC, and comps stay within sector; it cannot verify a valuation is 'correct' or the security is a good investment. Consult a licensed financial professional before acting."

### personal-financial-plan (budget + debt payoff)  [dedupe: appeared in two clusters]
- Frameworks: **CFP 5-step** (assess -> goals -> budget -> save/invest -> monitor); **50/30/20** on AFTER-TAX income (needs incl. minimum debt payments); **Financial Order of Operations** (1 employer match, 2 high-interest debt >~7-10%, 3 emergency fund 3mo dual-income / 6-12mo single, 4 tax-advantaged retirement, 5 low-interest debt last); **snowball** (smallest balance, momentum) vs **avalanche** (highest APR, min interest). Avalanche total interest <= snowball by construction.
- URLs: https://www.usbank.com/wealth-management/financial-perspectives/financial-planning/guide-to-financial-planning.html ; https://www.unfcu.org/financial-wellness/50-30-20-rule/ ; https://www.calculatorian.com/en/articles/financial/financial-operations-order ; https://www.cnbc.com/select/debt-snowball-vs-debt-avalanche/ ; https://www.fidelity.com/learning-center/personal-finance/avalanche-snowball-debt
- Provenance: documented-and-fetched; FOO is consensus heuristic (debated points flagged, not resolved). Gate: HUMAN/CFP; educational not licensed advice.

---

# Cluster 4 -- Education & real-life

### ubd-unit-builder (children's curriculum)
- Frameworks: **Understanding by Design / Backward Design** (Wiggins & McTighe) 3 stages: (1) desired results, (2) acceptable evidence, (3) learning plan (WHERETO). **Bloom's revised** verbs (Remember/Understand/Apply/Analyze/Evaluate/Create; ban "understand/know" as objective verbs). **UDL (CAST)** 3 principles: Engagement/Representation/Action-Expression (Guidelines 3.0). textstat for grade-level.
- Load-bearing rule: objectives-first, every objective maps to >=1 assessment, no orphan assessment, assessment Bloom level >= objective's.
- URLs: https://blog.eduplanet21.com/3-stages-of-the-understanding-by-design-template-eduplanet21 ; https://files.ascd.org/staticfiles/ascd/pdf/siteASCD/publications/UbD_WhitePaper0312.pdf ; https://tips.uark.edu/blooms-taxonomy-verb-chart/ ; https://udlguidelines.cast.org/
- Provenance: documented-and-fetched. Gate: teacher/parent sign-off; materials are drafts.

### ngss-science-lesson (children's STEM)
- Framework: **NGSS 3 dimensions** blended in each Performance Expectation = one **DCI** (Physical/Life/Earth-Space/Engineering) + one of **8 SEPs** + one **CCC**; PE code (e.g. 5-PS1-1) verbatim; clarification statements + assessment boundaries; phenomenon-driven; 3D assessment (not recall).
- URLs: https://greatminds.org/science/blog/phd-science/breaking-down-the-next-generation-science-standards ; https://www.nextgenscience.org/sites/default/files/Appendix%20F%20%20Science%20and%20Engineering%20Practices%20in%20the%20NGSS%20-%20FINAL%20060513.pdf ; https://ssec.si.edu/ngss-three-dimensional-learning-and-assessment
- Provenance: documented-and-fetched. Gate: teacher (grade-appropriateness + lab safety).

### phonics-scope-and-sequence (early literacy)
- Framework: **systematic synthetic phonics** (science of reading). Order simple->complex: letter-sounds/short vowels -> CVC -> blends/digraphs -> long vowels/silent-e -> vowel teams/diphthongs -> r-controlled -> multisyllabic (no forward reference = valid toposort of a prerequisite DAG). **Cumulative review 4-6 weeks** after each new skill (Wiley Blevins). Evidence: National Reading Panel 2000.
- Caveat: "there is no universally agreed upon scope and sequence" -> encode only true prerequisites; an adopted program's sequence wins.
- URLs: https://keystoliteracy.com/blog/systematic-phonics-scope-and-sequence/ ; https://www.readingrockets.org/sites/default/files/2023-10/Keys%20to%20Literacy%20Systematic-Phonics-Scope-and-Sequence.pdf ; https://leadinliteracy.com/a-science-of-reading-aligned-phonics-scope-and-sequence-for-k-2/
- Provenance: documented-and-fetched. Gate: teacher. Engine: PRD (or GOAL until every skill has >=4wk review).

### ats-resume-interview-prep (job search)
- Framework: **reverse-chronological, single-column, ATS-safe** (no tables/graphics/columns/headers-footers; Arial/Calibri 10-12pt); **quantified bullets** (action verb + task + result; aim >=70% with a number; "quantified achievements increase interview callbacks by 58%"); keyword coverage vs posting (exact matches, no stuffing; tailoring +40-60% ATS score); length 1pg <10yr, 2pg 10+. **STAR** stories 3-5 (Action ~60%, "I" not "we", quantified Result).
- URLs: https://bestjobsearchapps.com/articles/en/best-resume-format-for-2026-reversechronological-for-ats-and-recruiters ; https://www.rezi.ai/posts/ats-optimized-resume ; https://capd.mit.edu/resources/the-star-method-for-behavioral-interviews/ ; https://www.indeed.com/career-advice/interviewing/how-to-use-the-star-interview-response-technique
- Provenance: documented-and-fetched. Gate: HUMAN truthfulness check (no invented experience).

### rental-property-underwriting (real estate)
- Formulas: **Cap Rate = NOI / Value** (NOI = EGI - OpEx, EXCLUDES mortgage). **Cash-on-Cash = Annual Cash Flow / Total Cash Invested**. **DSCR** two forms (TRAP): residential = Gross Monthly Rent / Monthly PITIA; commercial = NOI / Annual Debt Service; PITIA = principal+interest+taxes+insurance+association; lenders want 1.20-1.25; 1.0 = break-even. **1% rule** = monthly rent >= 1% price (a SCREEN, not a guarantee). **50% rule** sanity check. Appraiser Form 1007 market rent binds (common deal-failure).
- URLs: https://brightpathinvestor.com/blog/rental-property-analysis.html ; https://dscrauthority.com/learn/how-dscr-is-calculated/ ; https://homeabroadinc.com/real-estate/1-percent-rule-rental-property/ ; https://www.fundedcapital.com/blog/how-to-calculate-dscr
- Provenance: documented-and-fetched. Gate: HUMAN buy/no-buy; educational, not advice.

### meal-nutrition-plan (everyday health)
- Framework: **USDA MyPlate / Dietary Guidelines 2020-2025**. 5 groups (Vegetables, Fruits, Grains, Protein, Dairy; oils not a group). Rules: half the plate fruits+veg (veg > fruit); >=50% fruit as whole fruit; >=half grains whole; dairy fat-free/low-fat; cup/oz-equivalents; USDA patterns 1,000-3,200 kcal (default 2,000); veg subgroups dark-green/red-orange/beans-peas/starchy/other.
- URLs: https://www.myplate.gov/ ; https://www.usda.gov/about-usda/news/blog/back-basics-all-about-myplate-food-groups ; https://www.dietaryguidelines.gov/sites/default/files/2020-12/Dietary_Guidelines_for_Americans_2020-2025.pdf
- Provenance: documented-and-fetched. Gate: HUMAN/dietitian (allergies/conditions); general wellness, NOT medical nutrition therapy.

---

# Cluster 5 -- Children's game production (G01-G17)

Learning-science + game-design frameworks. The frameworks/methodologies are
documented-and-fetched (many primary PDFs); the GAME TEMPLATES are design-mappings
onto the research (inferred, grounded, not RCT-validated). Every recipe carries a
`### US-000` smart-crawler patchright SOTA-research story and a mandatory human
child-safety + real-child-playtest gate.

**Cross-cutting game-design frameworks:**
- MDA (Mechanics-Dynamics-Aesthetics; Hunicke/LeBlanc/Zubek 2004) -- https://www.researchgate.net/publication/228884866_MDA_A_Formal_Approach_to_Game_Design_and_Game_Research
- Intrinsic integration (Habgood & Ainsworth -- "learning delivered through the core mechanic"; Zombie Division) -- https://shura.shu.ac.uk/3556/1/Habgood_Ainsworth_final.pdf
- Game-based learning vs gamification (content IS the game vs points bolted on) -- https://www.engageli.com/blog/gamification-vs.-game-based-learning
- Evidence-Centered Design (Mislevy: competency/evidence/task) + Stealth Assessment (Shute) -- https://files.eric.ed.gov/fulltext/ED522835.pdf ; https://files.eric.ed.gov/fulltext/ED612156.pdf
- LM-GM (Learning Mechanics <-> Game Mechanics; Arnab et al. 2015, SGM) -- https://bera-journals.onlinelibrary.wiley.com/doi/abs/10.1111/bjet.12113 ; https://seriousgamessociety.org/wp-content/uploads/2016/09/lmgm_framework.pdf
- Flow (Csikszentmihalyi; challenge-skill channel; difficulty curve) -- https://yukaichou.com/gamification-analysis/flow-theory-complete-guide-csikszentmihalyi-optimal-experience/
- Gee's producer principle (learner as producer) -- https://mason.gmu.edu/~lsmithg/jamespaulgee2print.html

**Early years (G01-G05):** Piaget sensorimotor circular reaction (https://www.ncbi.nlm.nih.gov/books/NBK537095/); AAP screen-time (https://health.choc.org/updated-aap-recommendations-for-screen-time/); NAEYC DAP (https://www.naeyc.org/resources/position-statements/dap/definition) + playful learning (https://www.naeyc.org/resources/pubs/yc/summer2022/power-playful-learning); phonological hierarchy (https://www.readingrockets.org/literacy-home/reading-101-guide-parents/your-kindergartener/phonological-and-phonemic-awareness ; https://www.naeyc.org/resources/pubs/tyc/winter2024/word-play-throughout-the-day); subitizing->counting (https://pmc.ncbi.nlm.nih.gov/articles/PMC6208324/ ; https://ies.ed.gov/learn/blog/new-early-math-toolkit-provides-solution-educator-professional-needs); Vygotsky ZPD/scaffolding + play (https://www.simplypsychology.org/zone-of-proximal-development.html ; https://www.myteachingcupboard.com/blog/vygotskys-play-theory-a-guide-for-play-based-teachers). SAFETY: choke/flash/dB thresholds are inferred common-practice -- confirm vs CPSC. Sorting-order sequence is educator-cited, NOT peer-reviewed acquisition-order research.

**Elementary (G06-G11):** intrinsic integration (Habgood, above); Simple View of Reading + phonics review (https://www.kyreadingresearch.org/wp-content/uploads/2025/09/Phonics-Review-K-3.pdf); repeated spaced retrieval (https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8126157/ ; https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11087082/ -- CAVEAT: RCTs used novel words / young DLD kids, so spacing params are a classroom pilot-hypothesis); number-line-over-pie fractions (https://www.teachley.com/best-fractions-games); CAL-ScratchJr RCT d=0.68 (https://www.sciencedirect.com/science/article/abs/pii/S0959475224001683 ; https://pmc.ncbi.nlm.nih.gov/articles/PMC11109739/); ECD/stealth (above).

**Secondary (G12-G17):** LM-GM + MDA + ECD/stealth (above; Physics Playground / Use Your Brainz exemplars https://myweb.fsu.edu/vshute/pdf/pvz.pdf); constructionism (Papert) + CT (Wing) + FACT/ScratchEd (https://www.sciencedirect.com/science/article/pii/S1871187125000215 ; https://scratched.gse.harvard.edu/sites/default/files/scratch_crosscurricular_integration_guide_0.pdf -- CAUTION: variables/initialization need explicit instruction); game-jam pedagogy process-over-product (https://educatorinnovator.org/game-jams-in-the-classroom/ ; https://files.eric.ed.gov/fulltext/EJ1064816.pdf) + engine study 2026 (https://www.frontiersin.org/journals/education/articles/10.3389/feduc.2025.1585602/full); PhET research-based sim design / implicit scaffolding (https://phet.colorado.edu/en/research ; https://pubs.acs.org/doi/10.1021/ed4005084); historical-thinking games "require not invite" -- Mission US / iCivics (https://www.sciencedirect.com/science/article/abs/pii/S2212868922000630 ; https://vision.icivics.org/education/).

## Provenance summary
Most framework names, formulas, and load-bearing quotes are documented-and-fetched
from the cited URLs. Fetched primary sources include Snowflake, jeffwalker.com,
FRCP Rule 8 (Cornell), Cochrane/GRADE, CFA/DCF, MyPlate/DGA. Some craft blogs
(video/podcast/article secondary sources) were search-summarized -- treat exact
wording as close-paraphrase. Every US-XXX decomposition is OUR structuring
(inferred), not a source claim. tooling assumptions (textstat, PySceneDetect,
ffprobe, OCR, perceptual-hash) are noted per recipe and degrade to llm-judge +
a surviving hard gate if absent.
