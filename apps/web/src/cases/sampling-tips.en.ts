/**
 * The (i) explanations of the sampling selector (S1): what each term means and the usual
 * standard to start from. Loaded with the selector's other words (`cases.sampling.tips`).
 */
export const tipsEn = {
  // Layer 1
  source: {
    text: 'Where the units (people, households, firms…) that can enter the sample come from.',
    std: 'An imported frame (a complete, up-to-date list) whenever one exists; it is the only source that allows a probability sample without field listing.',
  },
  unit: {
    text: 'The sampling unit: what is selected and becomes one case (a household, a person, a firm, a school…).',
    std: 'Name it plainly and keep it equal to the unit of analysis, or say how the person within it is chosen (e.g. the adult with the next birthday).',
  },
  populationKnown: {
    text: 'The population size N: how many units exist in total. It is a separate fact from having a list of them.',
    std: 'Use an official figure (census, register) when you have one. It only changes the sample size when the sample is more than about 5% of N.',
  },
  frameAvailable: {
    text: 'The sampling frame: a list from which units can be drawn one by one. Probability designs need one (or an area frame).',
    std: 'Check coverage before using it: units missing from the list can never be selected (coverage bias).',
  },
  // Layer 2
  family: {
    text: 'Probability designs give every unit a known chance of selection; non-probability designs do not, so their results cannot carry a margin of error by design.',
    std: 'Probability sampling for estimates you will generalise; non-probability for exploratory, hard-to-reach or quick studies, said plainly in the report.',
  },
  srs: {
    text: 'Simple random sampling: every set of n units has the same chance. Each unit has probability n/N.',
    std: 'The reference design: use it when the list has no useful order or groups.',
  },
  systematic: {
    text: 'Systematic sampling: a random start and then every k-th unit (k = N/n) of the list.',
    std: 'Sort the list by a meaningful variable (region, size) first: it spreads the sample like implicit stratification. Avoid lists with periodic patterns.',
  },
  stratified: {
    text: 'Stratified sampling: the list is split into groups (strata) and units are drawn within each one.',
    std: 'Stratify by variables related to what you measure (region, urban/rural). Keep at least 2 units per stratum to estimate variance.',
  },
  cluster: {
    text: 'Cluster sampling: groups (blocks, schools, villages) are drawn, then units within them. Cheaper in the field but less precise.',
    std: 'Prefer many small clusters to few large ones; at least 20–30 clusters. Set the design effect above 1 (often 1.5–2).',
  },
  multistage: {
    text: 'Multistage sampling: strata, then clusters (primary units) in each stratum, then units within each cluster.',
    std: 'The usual design for national household surveys: PPS selection of clusters and a fixed number of households per cluster (8–15).',
  },
  quota: {
    text: 'Quota sampling: units are taken until targets per cell (e.g. sex × age) are filled. Not random: inclusion probabilities are unknown.',
    std: 'Base the cells on official population figures and report it as a non-probability sample, without a margin of error.',
  },
  convenience: {
    text: 'Convenience sampling: whoever is easy to reach (volunteers, passers-by, a contact list).',
    std: 'Only for pilots and exploratory work; never present its results as representative.',
  },
  purposive: {
    text: 'Purposive (judgement) sampling: units chosen deliberately for what they are (experts, typical or extreme cases).',
    std: 'Write down the selection criteria; usual in qualitative and expert studies.',
  },
  snowball: {
    text: 'Snowball sampling: each participant refers others. For hidden or rare populations without a list.',
    std: 'Start from several varied seeds and limit referrals per person; consider respondent-driven sampling if you need estimates.',
  },
  adaptive: {
    text: 'Adaptive sampling: the sample grows around units where the trait is found (e.g. neighbours of a positive case).',
    std: 'For rare and clustered traits; plan the rule for adding units before fieldwork.',
  },
  timelocation: {
    text: 'Time-location sampling: places and time slots are listed and drawn, and people present then are interviewed.',
    std: 'For mobile populations (markets, transport, venues): list the venue × time slots and draw them at random.',
  },
  other: {
    text: 'Another documented method compatible with the study (e.g. web panels, mixed designs).',
    std: 'Describe it in full so it can be reproduced and weighted.',
  },
  census: {
    text: 'Census: every eligible unit of the list is interviewed; there is no selection and no sampling error.',
    std: 'Use it when the list is small or every unit matters; results still depend on coverage and response.',
  },
  strataVar: {
    text: 'The frame column that defines the strata (e.g. region).',
    std: 'A variable known for every unit and related to the main results; avoid strata with fewer than 2 units.',
  },
  clusterVar: {
    text: 'The frame column that groups units into clusters (e.g. block or village code).',
    std: 'A code that every unit has; clusters should be similar in size or selected with PPS.',
  },
  sizeVar: {
    text: 'Size measure for PPS (probability proportional to size): larger clusters get a larger chance of selection.',
    std: 'Number of households or people per cluster from the latest census.',
  },
  sortVar: {
    text: 'The order of the list before taking every k-th unit (implicit stratification).',
    std: 'Geographic order or a size variable; never an order that repeats in cycles.',
  },
  allocation: {
    text: 'How the sample is shared among strata. Proportional: as in the population. Equal: the same number per stratum. Manual: you set each one.',
    std: 'Proportional for national estimates; equal (or a minimum per stratum) when each stratum must be reported on its own. Weights then correct the shares.',
  },
  within: {
    text: 'How units are drawn inside each stratum: simple random or systematic.',
    std: 'Systematic over a sorted list spreads the sample better; simple random when the list has no order.',
  },
  clusters: {
    text: 'How many clusters (primary units) are drawn, in all or per stratum.',
    std: 'At least 20–30 clusters overall, and 2 or more per stratum.',
  },
  perCluster: {
    text: 'How many units are taken in each selected cluster (0 = all of them).',
    std: '8–15 households per cluster in household surveys; fewer per cluster lowers the design effect.',
  },
  pps: {
    text: 'Probability proportional to size: a cluster’s chance of selection follows its size; with a fixed number per cluster, every unit ends with a similar probability (self-weighting).',
    std: 'Recommended when clusters differ a lot in size.',
  },
  quotas: {
    text: 'Targets per cell (e.g. women 18–29). In a probability design they monitor the sample; in a quota design they are how units are selected.',
    std: 'Never replace selected units to fill a quota in a probability sample; correct with weights instead.',
  },
  // Layer 3
  objective: {
    text: 'What the sample must estimate, which decides the formula for its size.',
    std: 'A proportion (the most common case); a mean for amounts; a difference when comparing two groups; a fixed size when budget decides.',
  },
  confidence: {
    text: 'Confidence level: how often intervals built this way contain the true value.',
    std: '95% (z = 1.96). 90% for quick or low-stakes studies; 99% when errors are costly.',
  },
  margin: {
    text: 'Margin of error: the half-width of the confidence interval (± points) you accept for the estimate.',
    std: '±3 to ±5 percentage points for national figures; ±5 to ±10 for subgroups or small studies.',
  },
  p: {
    text: 'Expected proportion of the main result. The sample is largest when p = 50%.',
    std: '50% when unknown (the most conservative choice); otherwise a previous study’s value.',
  },
  marginMean: {
    text: 'Margin of error for a mean, in the units of the variable (e.g. ±500 pesos).',
    std: 'About 5–10% of the expected mean.',
  },
  sd: {
    text: 'Standard deviation of the variable: how spread its values are. Needed to size a mean.',
    std: 'From a previous survey or pilot; if unknown, about (maximum − minimum) / 4.',
  },
  p1: {
    text: 'Expected proportion in the first group being compared.',
    std: 'From previous data; the closer to 50%, the larger the sample.',
  },
  p2: {
    text: 'Expected proportion in the second group: the smallest difference worth detecting.',
    std: 'A difference of 5–10 points is typical; smaller differences need much larger samples.',
  },
  power: {
    text: 'Statistical power: the chance of detecting the difference if it really exists.',
    std: '80% (90% for confirmatory studies).',
  },
  deff: {
    text: 'Design effect: how much the design increases the variance compared with simple random sampling (1 = same).',
    std: '1 for simple random or stratified; 1.5–2 for cluster and multistage designs; take it from a similar earlier survey if you can.',
  },
  fixedN: {
    text: 'The number of completed interviews you aim for, set directly (budget or contract).',
    std: 'Check what margin of error it gives: about ±1/√n (n = 400 → ±5 points at 95%).',
  },
  eligibilityRate: {
    text: 'Share of selected units expected to be eligible (e.g. occupied dwellings, people in the target group).',
    std: 'From the frame’s quality or earlier fieldwork; 85–95% for good household lists.',
  },
  responseRate: {
    text: 'Share of eligible units expected to complete the interview.',
    std: 'Plan from similar studies: often 50–70% face to face, 20–40% by phone, lower on the web.',
  },
  reserveRate: {
    text: 'Extra units selected in reserve, released only by decision if response falls short.',
    std: '10–20% of the main sample. Release reserves in their random order, whole, never one by one to replace refusals.',
  },
  fpc: {
    text: 'Finite population correction: when the sample is a large share of the population, fewer units are needed.',
    std: 'Applied when N is known; it matters when n is more than about 5% of N.',
  },
  sizes: {
    text: 'Three different numbers: the completes the objective needs; the units to select so that, after eligibility and non-response, that many remain; and the cases to manage in the field, reserves included.',
    std: 'Selected = required ÷ (eligibility × response); cases = selected + reserves.',
  },
  eligibility: {
    text: 'Rule on the frame’s columns that decides who can be in the sample (e.g. case.age >= 18).',
    std: 'Match the study’s target population exactly; empty means every unit.',
  },
  exclusions: {
    text: 'Eligible units left out on purpose (e.g. inaccessible areas). They reduce coverage.',
    std: 'Keep them few and report them with the results.',
  },
  substitution: {
    text: 'Substitution: replacing a unit that cannot be interviewed. Done here only by a predefined rule, recorded on both cases.',
    std: 'Avoid it in probability samples (it can bias results); prefer releasing reserves. If used, only for final non-contact or refusal.',
  },
  rule: {
    text: 'Which reserve replaces the unit: one from the same stratum, or the next reserve in order.',
    std: 'Same stratum keeps the design’s balance.',
  },
  reasons: {
    text: 'The final results that allow a substitute.',
    std: 'Refusal and non-contact after the planned number of visits or calls; never ineligibility.',
  },
};
