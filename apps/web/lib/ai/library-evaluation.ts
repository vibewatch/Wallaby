/**
 * A small library and 20 questions for measuring how well "Ask my library" finds the paragraphs
 * that answer a question. Retrieval only: no model is called. `scripts/evaluate-library-retrieval.ts`
 * prints the numbers recorded in docs/architecture/studio.md, and the integration tests run the same corpus.
 */

export type EvaluationArticle = { key: string; title: string; tags: string[]; paragraphs: string[] };
/** `relevant` lists the paragraphs (by article key and `articleParagraphs` index) that answer the question. */
export type EvaluationQuestion = { question: string; relevant: { key: string; paragraph: number }[]; tag?: string };

export const evaluationArticles: EvaluationArticle[] = [
  { key: "tides", title: "Why the sea rises twice a day", tags: ["science", "ocean"], paragraphs: [
    "Anyone who has spent a day at the beach has watched the waterline creep up the sand and retreat again.",
    "The moon's gravity pulls on the oceans, raising a bulge of water on the side of Earth that faces it.",
    "A second bulge forms on the far side, where the moon's pull is weakest, so most coasts see two high tides and two low tides every day.",
    "When the sun and moon line up at new and full moon, their pulls add together and produce spring tides with the largest range.",
    "At the quarter moons the sun partly cancels the moon, giving neap tides with a small range.",
  ] },
  { key: "coral", title: "The night the reef spawns", tags: ["science", "ocean"], paragraphs: [
    "Once a year, divers on the Great Barrier Reef witness an underwater snowstorm.",
    "Corals release bundles of eggs and sperm in a single synchronized event a few nights after the November full moon.",
    "Researchers think the corals read moonlight, water temperature, and day length to time their spawning.",
    "Warming water bleaches corals: stressed polyps expel the algae that feed them and turn white.",
    "A bleached reef can recover if temperatures fall quickly, but repeated heatwaves leave too little time.",
  ] },
  { key: "bees", title: "How honeybees decide where to live", tags: ["science", "nature"], paragraphs: [
    "In late spring a crowded hive splits, and thousands of bees leave with the old queen.",
    "Scout bees search the countryside for cavities and report back with a waggle dance whose length encodes distance.",
    "Scouts that found better sites dance longer, recruiting more scouts, until one site reaches a quorum.",
    "The swarm then flies to its new home, guided by scouts that streak through the cloud toward the chosen site.",
  ] },
  { key: "sourdough", title: "A beginner's sourdough", tags: ["food"], paragraphs: [
    "A sourdough starter is flour and water colonized by wild yeast and lactic acid bacteria.",
    "Feed the starter twice a day; it is ready when it doubles within six hours of feeding.",
    "The bacteria produce lactic and acetic acids, which give the bread its sour flavor and help it keep longer.",
    "A long, cold proof in the refrigerator deepens the flavor and makes the dough easier to score.",
    "Bake in a preheated Dutch oven so the trapped steam lets the loaf spring before the crust sets.",
  ] },
  { key: "kimchi", title: "Fermentation in a Korean kitchen", tags: ["food"], paragraphs: [
    "Kimchi begins with salted napa cabbage, which draws out water and keeps unwanted microbes away.",
    "Lactic acid bacteria already living on the vegetables turn their sugars into acid over several days.",
    "Families traditionally made a winter's supply together in an autumn event called kimjang.",
    "Older, sourer kimchi is prized for stews, while fresh kimchi is eaten as a crisp side dish.",
  ] },
  { key: "coffee", title: "What caffeine does to your brain", tags: ["health"], paragraphs: [
    "Through the day, a molecule called adenosine builds up in the brain and makes us feel sleepy.",
    "Caffeine fits the same receptors as adenosine and blocks them, so the sleepy signal never lands.",
    "Its half-life is about five hours, which means an afternoon coffee is still half active at bedtime.",
    "Regular drinkers grow extra receptors, which is why skipping the morning cup brings a headache.",
  ] },
  { key: "sleep", title: "The case for a regular bedtime", tags: ["health"], paragraphs: [
    "Sleep researchers keep returning to one unglamorous habit: going to bed and waking at the same time.",
    "During deep sleep the brain clears metabolic waste through the glymphatic system.",
    "REM sleep appears to help consolidate memories and process emotions.",
    "Bright screens late at night delay the release of melatonin and push the body clock later.",
    "Adults who sleep less than six hours show measurable drops in attention and reaction time.",
  ] },
  { key: "volcanoes", title: "Reading a restless volcano", tags: ["science", "earth"], paragraphs: [
    "Volcanologists cannot see magma directly, so they watch for its side effects.",
    "Swarms of small earthquakes often mean magma is forcing its way through rock.",
    "Satellites measure the ground swelling by centimeters as a magma chamber fills.",
    "Rising sulfur dioxide in the gas plume suggests fresh magma is close to the surface.",
  ] },
  { key: "glaciers", title: "Glaciers in retreat", tags: ["science", "earth", "climate"], paragraphs: [
    "Glaciers grow where more snow falls in winter than melts in summer.",
    "Most mountain glaciers have been shrinking since the late nineteenth century, and the loss has accelerated.",
    "Meltwater from glaciers feeds rivers that hundreds of millions of people rely on during dry seasons.",
    "As glaciers retreat they can leave unstable lakes dammed by loose rock that may burst without warning.",
  ] },
  { key: "printing", title: "Gutenberg's real invention", tags: ["history"], paragraphs: [
    "Printing from carved wooden blocks was centuries old when Johannes Gutenberg began his work in Mainz.",
    "His breakthrough was a hand mould for casting large numbers of identical metal letters.",
    "He also developed an oil-based ink that stuck to metal type, and adapted the screw press.",
    "Within fifty years, presses in more than two hundred European cities had printed millions of books.",
  ] },
  { key: "aqueducts", title: "How Rome moved water", tags: ["history"], paragraphs: [
    "At its height, Rome was supplied by eleven aqueducts carrying water from distant springs.",
    "Engineers kept a gentle, steady gradient over dozens of kilometers so the water flowed by gravity alone.",
    "Most of each aqueduct ran underground; the famous arches carried it across valleys.",
    "The water fed public fountains, baths, and the homes of the wealthy, and it flowed continuously.",
  ] },
  { key: "remote", title: "What we learned from working remotely", tags: ["work"], paragraphs: [
    "When offices closed in 2020, millions of people learned to work from their kitchen tables.",
    "Many teams found that writing decisions down replaced the hallway conversations they had lost.",
    "Without a commute, people gained hours each week but often worked longer days.",
    "Managers who measured output rather than hours online reported the smoothest transition.",
  ] },
  { key: "meetings", title: "Fewer, better meetings", tags: ["work"], paragraphs: [
    "A meeting without an agenda is a meeting that will run long.",
    "Send a written proposal beforehand so the meeting is spent deciding, not reading.",
    "Asynchronous updates in a shared document can replace most status meetings for distributed teams.",
    "End every meeting by naming who owns each decision and by when.",
  ] },
  { key: "batteries", title: "Inside an electric car battery", tags: ["technology", "climate"], paragraphs: [
    "An electric car's battery pack holds thousands of lithium-ion cells wired together.",
    "Charging pushes lithium ions from the cathode into the graphite anode; driving lets them flow back.",
    "Fast charging generates heat, so cars cool their packs with liquid to protect the cells.",
    "Most packs keep over eighty percent of their capacity after ten years of driving.",
  ] },
  { key: "solar", title: "Rooftop solar, explained", tags: ["technology", "climate"], paragraphs: [
    "A solar panel is a sandwich of silicon layers that releases electrons when sunlight hits it.",
    "Panels produce direct current, which an inverter converts into the alternating current a house uses.",
    "Panel prices fell by about ninety percent between 2010 and 2020.",
    "A home battery stores midday surplus for the evening, when demand peaks.",
  ] },
  { key: "passwords", title: "Passwords that resist attackers", tags: ["technology", "security"], paragraphs: [
    "Attackers rarely guess passwords one by one; they test leaked lists against many sites at once.",
    "Reusing a password means one breach unlocks every account that shares it.",
    "A password manager generates a long random password for each site and remembers it for you.",
    "Two-factor authentication stops most account takeovers even when a password leaks.",
  ] },
  { key: "octopus", title: "The octopus mind", tags: ["science", "nature", "ocean"], paragraphs: [
    "An octopus has about five hundred million neurons, two thirds of them in its arms.",
    "Each arm can taste and grip on its own, as if it had a mind of its own.",
    "In aquariums, octopuses have learned to unscrew jars and escape their tanks at night.",
    "Their skin changes color in milliseconds using pigment cells controlled by nerves.",
  ] },
  { key: "jazz", title: "Learning to improvise", tags: ["music"], paragraphs: [
    "Jazz improvisation sounds spontaneous, but it rests on years of absorbing a musical vocabulary.",
    "Players learn solos by ear and transcribe them, internalizing phrases they later recombine.",
    "Over a chord progression, a soloist targets chord tones on strong beats to sound connected to the harmony.",
    "Listening to the band matters as much as playing: a good solo answers what the drummer and pianist offer.",
  ] },
  { key: "marathon", title: "Training for your first marathon", tags: ["health", "sport"], paragraphs: [
    "Most first-time marathoners train for about sixteen to twenty weeks.",
    "The long run grows gradually each week, building to about thirty kilometers three weeks before the race.",
    "Most training should be at an easy, conversational pace that builds the aerobic base.",
    "Reduce training in the final weeks, a taper, so the legs arrive fresh on race day.",
    "During the race, take in carbohydrates regularly to avoid hitting the wall.",
  ] },
  { key: "trees", title: "Cooling cities with trees", tags: ["climate", "cities"], paragraphs: [
    "On summer afternoons, asphalt and concrete make city centers several degrees hotter than the countryside, an effect called the urban heat island.",
    "Street trees cool the air by shading pavement and by evaporating water through their leaves.",
    "Neighborhoods with fewer trees, often poorer ones, suffer the most during heatwaves.",
    "Cities from Paris to Melbourne have set targets to expand their tree canopy.",
  ] },
  { key: "inflation", title: "Why prices rise", tags: ["economics"], paragraphs: [
    "Inflation is a broad rise in prices that reduces what each unit of money can buy.",
    "Central banks raise interest rates to cool spending and bring inflation back toward their target.",
    "Supply shocks, such as a sudden jump in energy prices, can push inflation up even when demand is steady.",
    "Wages that lag behind prices mean households feel poorer even when they earn more.",
  ] },
  { key: "chess", title: "Opening principles in chess", tags: ["games"], paragraphs: [
    "In the opening, aim to control the center squares with pawns and pieces.",
    "Develop knights and bishops before moving the same piece twice.",
    "Castle early to protect the king and connect the rooks.",
    "Avoid bringing the queen out too soon, where it can be chased by minor pieces.",
  ] },
  { key: "typography", title: "Choosing a typeface for reading", tags: ["design"], paragraphs: [
    "For long reading, comfortable line length matters more than the typeface itself: about sixty to seventy-five characters.",
    "Generous line spacing, around one and a half times the font size, keeps the eye on track.",
    "Serif and sans-serif faces are equally readable on modern high-resolution screens.",
  ] },
  { key: "mars", title: "Driving on Mars", tags: ["science", "space"], paragraphs: [
    "Radio signals take between four and twenty-four minutes to travel between Earth and Mars.",
    "Because of that delay, rovers drive themselves using cameras that map hazards in three dimensions.",
    "Perseverance collects rock cores in sealed tubes for a future mission to bring back to Earth.",
    "A small helicopter, Ingenuity, proved that powered flight is possible in the thin Martian air.",
  ] },
];

const evaluationQuestions: EvaluationQuestion[] = [
  { question: "What causes the tides?", relevant: [{ key: "tides", paragraph: 1 }, { key: "tides", paragraph: 2 }] },
  { question: "Why are spring tides bigger than neap tides?", relevant: [{ key: "tides", paragraph: 3 }, { key: "tides", paragraph: 4 }] },
  { question: "How does the moon influence life in the ocean?", relevant: [{ key: "tides", paragraph: 1 }, { key: "coral", paragraph: 1 }, { key: "coral", paragraph: 2 }] },
  { question: "Why do coral reefs turn white?", relevant: [{ key: "coral", paragraph: 3 }] },
  { question: "How do bees choose a new nest site?", relevant: [{ key: "bees", paragraph: 1 }, { key: "bees", paragraph: 2 }] },
  { question: "Which microbes make fermented foods sour?", relevant: [{ key: "sourdough", paragraph: 2 }, { key: "kimchi", paragraph: 1 }] },
  { question: "When is a sourdough starter ready to use?", relevant: [{ key: "sourdough", paragraph: 1 }] },
  { question: "Why does an afternoon coffee hurt my sleep?", relevant: [{ key: "coffee", paragraph: 2 }, { key: "coffee", paragraph: 1 }] },
  { question: "What does deep sleep do for the brain?", relevant: [{ key: "sleep", paragraph: 1 }, { key: "sleep", paragraph: 2 }] },
  { question: "What warning signs come before a volcanic eruption?", relevant: [{ key: "volcanoes", paragraph: 1 }, { key: "volcanoes", paragraph: 2 }, { key: "volcanoes", paragraph: 3 }] },
  { question: "Why does melting glacier ice matter for people downstream?", relevant: [{ key: "glaciers", paragraph: 2 }, { key: "glaciers", paragraph: 3 }] },
  { question: "What did Gutenberg actually invent?", relevant: [{ key: "printing", paragraph: 1 }, { key: "printing", paragraph: 2 }] },
  { question: "How did Roman aqueducts move water without pumps?", relevant: [{ key: "aqueducts", paragraph: 1 }] },
  { question: "How should distributed teams replace status meetings?", relevant: [{ key: "meetings", paragraph: 2 }, { key: "remote", paragraph: 1 }] },
  { question: "How long do electric car batteries last?", relevant: [{ key: "batteries", paragraph: 3 }] },
  { question: "Why do people need a password manager?", relevant: [{ key: "passwords", paragraph: 1 }, { key: "passwords", paragraph: 2 }] },
  { question: "How intelligent are octopuses?", relevant: [{ key: "octopus", paragraph: 0 }, { key: "octopus", paragraph: 2 }] },
  { question: "How should I pace my long runs before a marathon?", relevant: [{ key: "marathon", paragraph: 1 }, { key: "marathon", paragraph: 2 }] },
  { question: "How do trees cool down a city during a heatwave?", relevant: [{ key: "trees", paragraph: 0 }, { key: "trees", paragraph: 1 }] },
  { question: "What lowers the cost of solar power and storage?", relevant: [{ key: "solar", paragraph: 2 }, { key: "solar", paragraph: 3 }], tag: "climate" },
];

/** Sentences for filler articles: plausible prose that answers none of the questions. */
const fillerSentences = [
  "The committee reviewed the proposal and asked for a revised budget by Friday.",
  "Our neighborhood library extended its opening hours this autumn.",
  "The museum's new wing displays ceramics from three centuries.",
  "Several readers wrote in to share their favorite hiking trails.",
  "The quarterly report shows steady growth in subscriptions.",
  "A local bakery won an award for its rye crackers.",
  "The festival returns next year with a larger stage and more performers.",
  "Volunteers repainted the community hall over a long weekend.",
  "The train timetable changes on the first Sunday of the month.",
  "An exhibition of vintage posters opened downtown.",
  "The council approved new bicycle lanes along the river.",
  "Students presented their projects to a panel of judges.",
  "The film adaptation keeps the novel's quiet ending.",
  "Ticket sales for the concert series exceeded expectations.",
  "A new podcast interviews architects about their first buildings.",
  "The garden club meets on Tuesday evenings in the greenhouse.",
];

/** `count` filler articles, so a test library can be as large as the acceptance criteria ask (100 articles). */
export function fillerArticles(count: number): EvaluationArticle[] {
  return Array.from({ length: count }, (_, index) => ({
    key: `filler-${index}`,
    title: `Community notes ${index + 1}`,
    tags: ["notes"],
    paragraphs: Array.from({ length: 4 }, (_, paragraph) => [0, 1].map((offset) => fillerSentences[(index * 3 + paragraph * 5 + offset * 7) % fillerSentences.length]).join(" ")),
  }));
}

export function articleHtml(article: EvaluationArticle): string {
  return article.paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join("\n");
}

export type RecallReport = {
  questions: number;
  k: number;
  /** Share of all relevant paragraphs that were retrieved. */
  paragraphRecall: number;
  /** Share of questions where at least one relevant paragraph was retrieved. */
  hitRate: number;
  /** Share of relevant articles that had at least one paragraph retrieved. */
  articleRecall: number;
  misses: { question: string; missing: string[] }[];
};

/** Recall of a retrieval function over the question set, given the entry id of each article key. */
export async function measureRecall(retrieve: (question: EvaluationQuestion) => Promise<{ entryId: string; paragraph: number }[]>, ids: Record<string, string>, k: number): Promise<RecallReport> {
  let relevantParagraphs = 0;
  let foundParagraphs = 0;
  let hits = 0;
  let relevantArticles = 0;
  let foundArticles = 0;
  const misses: RecallReport["misses"] = [];
  for (const question of evaluationQuestions) {
    const retrieved = (await retrieve(question)).slice(0, k);
    const got = new Set(retrieved.map((item) => `${item.entryId}#${item.paragraph}`));
    const gotEntries = new Set(retrieved.map((item) => item.entryId));
    const missing = question.relevant.filter((item) => !got.has(`${ids[item.key]}#${item.paragraph}`));
    relevantParagraphs += question.relevant.length;
    foundParagraphs += question.relevant.length - missing.length;
    if (missing.length < question.relevant.length) hits += 1;
    const articles = [...new Set(question.relevant.map((item) => item.key))];
    relevantArticles += articles.length;
    foundArticles += articles.filter((key) => gotEntries.has(ids[key])).length;
    if (missing.length) misses.push({ question: question.question, missing: missing.map((item) => `${item.key}#${item.paragraph}`) });
  }
  return {
    questions: evaluationQuestions.length,
    k,
    paragraphRecall: foundParagraphs / relevantParagraphs,
    hitRate: hits / evaluationQuestions.length,
    articleRecall: foundArticles / relevantArticles,
    misses,
  };
}
