/**
 * The library shown in the documentation's screenshots: articles written for it, so the images
 * contain no one's real data and nothing under someone else's copyright.
 */
export type DocsArticle = { slug: string; title: string; domain: string; tags: string[]; starred?: boolean; archived?: boolean; paragraphs: string[] };

export const docsArticles: DocsArticle[] = [
  {
    slug: "batteries",
    title: "Why phone batteries wear out",
    domain: "science.example",
    tags: ["science", "tech"],
    starred: true,
    paragraphs: [
      "A lithium-ion battery stores energy by moving lithium ions between two electrodes. When you charge the phone, ions travel from the cathode to the graphite anode; when you use it, they travel back.",
      "Every trip wears the battery a little. A thin crust called the solid electrolyte interphase grows on the anode, and each time it thickens it traps lithium that can no longer carry charge.",
      "Most phone batteries keep about 80 percent of their original capacity after 500 full cycles. A full cycle is 100 percent of capacity used, so two days of draining from 100 to 50 percent count as one.",
      "Heat is the biggest accelerator. Cells stored at 40 °C lose capacity roughly twice as fast as cells stored at 25 °C over a year.",
      "Sitting at a full charge also stresses the battery. That is why many phones now pause charging at 80 percent overnight and finish just before the alarm goes off.",
      "Fast charging is less harmful than people fear, as long as the phone stays cool. The damage comes from the heat, not the speed itself.",
      "The practical advice is short: keep the phone out of hot cars and direct sun, use the built-in charge limit, and do not worry about topping up during the day.",
    ],
  },
  {
    slug: "harbor",
    title: "A short history of Port Ellis harbor",
    domain: "history.example",
    tags: ["history"],
    paragraphs: [
      "Port Ellis began as a fishing village of a few dozen families on a sheltered bay. The first stone pier was finished in 1852, paid for by a levy on every barrel of salted herring.",
      "The railway reached the town in 1879. Within ten years the harbor handled more coal than fish, and the population grew from 2,000 to almost 9,000.",
      "In 1903 a storm destroyed the outer breakwater and sank eleven ships at anchor. The town rebuilt it in granite between 1905 and 1911, making it twice as long as before.",
      "Both world wars brought naval traffic, and in 1942 the harbor was dredged to take larger ships. The fishing fleet, squeezed out of the inner basin, moved to a new quay on the north shore.",
      "Coal shipments peaked in 1957 at 1.2 million tons and then fell quickly as power stations switched to oil. The last coal train ran in 1971.",
      "In 1986 the old warehouses were turned into a maritime museum and apartments. Today the harbor is mostly used by ferries and pleasure boats, and the herring levy is remembered only in the name of Barrel Street.",
    ],
  },
  {
    slug: "stand-up",
    title: "The case against the daily stand-up",
    domain: "essays.example",
    tags: ["work"],
    paragraphs: [
      "The daily stand-up was meant to be fifteen minutes in which a team shares progress and surfaces blockers. In many teams it has become a status report delivered to a manager, and I think it should go.",
      "My first objection is cost. A ten-person team that meets for twenty minutes each morning spends more than sixteen person-hours a week, and the meeting lands exactly when people are freshest.",
      "My second objection is that blockers rarely wait for the next morning. A developer who is stuck at 2 p.m. should ask for help at 2 p.m., not hold the question for nineteen hours.",
      "Defenders say the ritual builds cohesion, especially for remote teams. That is a fair point, but cohesion can come from a weekly conversation that is actually about the work.",
      "What I propose instead is a written update in the team channel by ten each morning, three lines at most, and a thirty-minute call on Mondays for planning and on Thursdays for anything that needs a conversation.",
      "A team I worked with tried this for a quarter. They reported fewer interruptions and no drop in how quickly problems were raised, though two people missed seeing their colleagues every day.",
    ],
  },
  {
    slug: "teahouse",
    title: "城市里的茶馆",
    domain: "culture.example",
    tags: ["culture", "中文"],
    paragraphs: [
      "在成都，茶馆不只是喝茶的地方，也是街坊邻居聊天、下棋、看报的客厅。老人们常常一坐就是一个下午。",
      "一杯盖碗茶通常只要十几元，续水不再收费。茶客可以从早上坐到傍晚，店家也不会催促。",
      "上世纪八十年代，城里的老茶馆一度减少，很多被拆掉改成了商店。到了二〇一〇年以后，年轻人重新发现了茶馆，一些新店开始结合咖啡、书店和展览。",
      "也有人担心，新式茶馆价格更高，失去了老茶馆面向所有人的特点。一位经营了三十年茶馆的老板说，他宁愿少赚一点，也要让老街坊喝得起。",
      "对外地游客来说，坐进一家老茶馆、点一杯茉莉花茶、听隔壁桌讨论菜价，是了解这座城市最轻松的方式。",
    ],
  },
  {
    slug: "tomatoes",
    title: "Growing tomatoes on a balcony",
    domain: "garden.example",
    tags: ["garden"],
    paragraphs: [
      "Tomatoes grow well in pots as long as they get six to eight hours of direct sun. A south-facing balcony is ideal; an east-facing one works for smaller cherry varieties.",
      "Use a container of at least 20 liters per plant, with drainage holes, and fill it with a peat-free potting mix rather than garden soil, which compacts in pots.",
      "Water deeply when the top few centimeters of soil are dry, usually every day in summer. Uneven watering causes the fruit to split and can lead to blossom-end rot.",
      "Feed every two weeks with a high-potassium fertilizer once the first flowers appear, and pinch out the side shoots of tall varieties so the plant puts its energy into fruit.",
      "Pick the fruit when it is fully colored and gives slightly under the thumb. Tomatoes keep ripening indoors, so a cold snap is no reason to lose the last of the crop.",
    ],
  },
  {
    slug: "sleep",
    title: "What a good night's sleep actually does",
    domain: "health.example",
    tags: ["health", "science"],
    paragraphs: [
      "Sleep is not one state but a cycle that repeats four or five times a night. Each cycle moves from light sleep into deep slow-wave sleep and then into rapid eye movement, or REM, sleep.",
      "Deep sleep dominates the first half of the night. It is when the body releases most of its growth hormone and when the brain appears to consolidate facts learned during the day.",
      "REM sleep grows longer toward morning. It is linked to emotional processing and to the kind of memory that connects ideas, which is one reason a problem can look different after a night's rest.",
      "Most adults need seven to nine hours. Sleeping six hours for two weeks impairs attention about as much as staying awake for a full night, and people in that state underestimate how impaired they are.",
      "The most reliable improvements are dull ones: a regular wake-up time, daylight in the morning, a cool and dark bedroom, and no caffeine in the eight hours before bed.",
    ],
  },
  {
    slug: "library-hours",
    title: "The library extends its opening hours",
    domain: "news.example",
    tags: ["news"],
    archived: true,
    paragraphs: [
      "From 6 January, the Riverside public library will stay open until 9 p.m. on weekdays, two hours later than now.",
      "The change is funded by a one-year grant, and the library will decide in December whether to keep the longer hours based on how many people use them.",
    ],
  },
];

/** Highlights added to the articles above, quoted exactly from them. */
export const docsHighlights: { slug: string; quote: string; note?: string; color?: string }[] = [
  { slug: "batteries", quote: "Heat is the biggest accelerator.", note: "Keep the phone out of the car in summer.", color: "yellow" },
  { slug: "batteries", quote: "The damage comes from the heat, not the speed itself.", color: "green" },
  { slug: "stand-up", quote: "blockers rarely wait for the next morning", note: "Try the written update for a month.", color: "blue" },
  { slug: "sleep", quote: "a regular wake-up time, daylight in the morning, a cool and dark bedroom", color: "pink" },
];
