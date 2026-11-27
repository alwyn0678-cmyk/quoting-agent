/**
 * Curated major airports for air general cargo (P1b air). Only codes in this list are priceable: the
 * gate treats any other IATA code as not identified, and tariffs reference these codes.
 *
 * Provenance: every IATA code, official name and country was checked on 2026-11-27 against OurAirports
 * (https://ourairports.com/data/, public domain — see NOTICE). `city` is the city the airport serves
 * (OurAirports' municipality differs for some, e.g. NRT is in Narita and serves Tokyo); airports of one
 * city share it, so naming the city is consistent with each of them; a listed city's other major
 * airports are listed too (London, Paris, Shanghai, Beijing, Dubai, Istanbul, Milan, Seoul, Frankfurt:
 * OurAirports gives HHN the municipality "Frankfurt am Main (Lautzenhausen)"), so a text naming one of
 * them never passes as another. City names and airport aliases in en/nl/de/es/pt/zh were added by
 * this project, not taken from OurAirports (ASSUMPTIONS.md K1).
 */

export interface Airport {
  iata: string;
  /** Official name (OurAirports). */
  name: string;
  /** Served city, in English; a key of CITY_NAMES. */
  city: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** Names that identify this airport alone (not its city). */
  aliases: readonly string[];
}

/** A served city's names in en/nl/de/es/pt/zh and common spellings (shared by the city's airports). */
const CITY_NAMES: Readonly<Record<string, readonly string[]>> = {
  "Amsterdam": ["Amsterdam", "阿姆斯特丹"],
  "London": ["London", "Londen", "Londres", "伦敦"],
  "New York": ["New York", "Nueva York", "Nova York", "Nova Iorque", "NYC", "纽约"],
  "Chicago": ["Chicago", "芝加哥"],
  "Frankfurt": ["Frankfurt", "Frankfurt am Main", "Fráncfort", "Francoforte", "法兰克福"],
  "Los Angeles": ["Los Angeles", "Los Ángeles", "洛杉矶"],
  "Tokyo": ["Tokyo", "Tokio", "Tóquio", "东京"],
  "Singapore": ["Singapore", "Singapur", "Singapura", "Cingapura", "新加坡"],
  "Johannesburg": ["Johannesburg", "Johannesburgo", "Joanesburgo", "约翰内斯堡", "约堡"],
  "Cape Town": ["Cape Town", "Kaapstad", "Kapstadt", "Ciudad del Cabo", "Cidade do Cabo", "开普敦"],
  "Hong Kong": ["Hong Kong", "Hongkong", "香港"],
  "Shanghai": ["Shanghai", "Shanghái", "Schanghai", "Xangai", "上海"],
  "Beijing": ["Beijing", "Peking", "Pekín", "Pequim", "北京"],
  "Guangzhou": ["Guangzhou", "Cantón", "Cantão", "广州"], // not "Kanton": a Swiss canton (review A)
  "Shenzhen": ["Shenzhen", "深圳"],
  "Seoul": ["Seoul", "Seúl", "Seul", "首尔"],
  "Taipei": ["Taipei", "Taipéi", "台北"],
  "Bangkok": ["Bangkok", "Banguecoque", "曼谷"],
  "Kuala Lumpur": ["Kuala Lumpur", "吉隆坡"],
  "Delhi": ["Delhi", "New Delhi", "Neu-Delhi", "Nueva Delhi", "Nova Deli", "Nova Délhi", "德里", "新德里"],
  "Mumbai": ["Mumbai", "Bombay", "Bombaim", "孟买"],
  "Dubai": ["Dubai", "Dubái", "迪拜"],
  "Doha": ["Doha", "多哈"],
  "Istanbul": ["Istanbul", "İstanbul", "Estambul", "Istambul", "伊斯坦布尔"],
  "Paris": ["Paris", "Parijs", "París", "巴黎"],
  "Liège": ["Liège", "Luik", "Lüttich", "Lieja", "列日"],
  "Brussels": ["Brussels", "Brussel", "Brüssel", "Bruselas", "Bruxelas", "Bruxelles", "布鲁塞尔"],
  "Leipzig": ["Leipzig", "莱比锡"],
  "Munich": ["Munich", "München", "Múnich", "Munique", "慕尼黑"],
  "Luxembourg": ["Luxembourg", "Luxemburg", "Luxemburgo", "卢森堡"],
  "Madrid": ["Madrid", "马德里"],
  "Milan": ["Milan", "Milaan", "Mailand", "Milán", "Milão", "Milano", "米兰"],
  "Zurich": ["Zurich", "Zürich", "Zúrich", "Zurique", "苏黎世"],
  "Miami": ["Miami", "迈阿密"],
  "Atlanta": ["Atlanta", "亚特兰大"],
  "Dallas": ["Dallas", "Fort Worth", "Dallas Fort Worth", "达拉斯"],
  "Anchorage": ["Anchorage", "安克雷奇", "安克拉治"],
  "Toronto": ["Toronto", "多伦多"],
  "São Paulo": ["São Paulo", "Sao Paulo", "San Pablo", "圣保罗"],
  "Buenos Aires": ["Buenos Aires", "布宜诺斯艾利斯"],
  "Nairobi": ["Nairobi", "内罗毕"],
  "Sydney": ["Sydney", "Sídney", "悉尼"],
  "Melbourne": ["Melbourne", "墨尔本"],
};

const a = (iata: string, name: string, city: string, country: string, aliases: readonly string[] = []): Airport => ({ iata, name, city, country, aliases });

export const AIRPORTS: Readonly<Record<string, Airport>> = Object.fromEntries(
  [
    a("AMS", "Amsterdam Airport Schiphol", "Amsterdam", "NL", ["Schiphol", "史基浦"]),
    a("LHR", "London Heathrow Airport", "London", "GB", ["Heathrow", "希思罗"]),
    a("LGW", "London Gatwick Airport", "London", "GB", ["Gatwick", "盖特威克"]),
    a("STN", "London Stansted Airport", "London", "GB", ["Stansted", "斯坦斯特德"]),
    a("LTN", "London Luton Airport", "London", "GB", ["Luton", "卢顿"]),
    a("JFK", "John F. Kennedy International Airport", "New York", "US", ["JFK", "John F. Kennedy", "John F Kennedy", "Kennedy", "肯尼迪"]),
    a("EWR", "Newark Liberty International Airport", "New York", "US", ["Newark", "Newark Liberty", "纽瓦克"]),
    a("ORD", "Chicago O'Hare International Airport", "Chicago", "US", ["O'Hare", "OHare", "奥黑尔"]),
    a("FRA", "Frankfurt Main Airport", "Frankfurt", "DE", ["Rhein-Main", "Frankfurt Main"]),
    a("HHN", "Frankfurt-Hahn Airport", "Frankfurt", "DE", ["Frankfurt-Hahn", "Hahn", "哈恩"]),
    a("LAX", "Los Angeles International Airport", "Los Angeles", "US"),
    a("NRT", "Narita International Airport", "Tokyo", "JP", ["Narita", "成田"]),
    a("HND", "Tokyo Haneda International Airport", "Tokyo", "JP", ["Haneda", "羽田"]),
    a("SIN", "Singapore Changi Airport", "Singapore", "SG", ["Changi", "樟宜"]),
    a("JNB", "O.R. Tambo International Airport", "Johannesburg", "ZA", ["O.R. Tambo", "OR Tambo", "坦博"]),
    a("CPT", "Cape Town International Airport", "Cape Town", "ZA"),
    a("HKG", "Hong Kong International Airport", "Hong Kong", "HK", ["Chek Lap Kok", "赤鱲角"]),
    a("PVG", "Shanghai Pudong International Airport", "Shanghai", "CN", ["Pudong", "浦东"]),
    a("SHA", "Shanghai Hongqiao International Airport", "Shanghai", "CN", ["Hongqiao", "虹桥"]),
    a("PEK", "Beijing Capital International Airport", "Beijing", "CN", ["Beijing Capital", "首都机场", "首都国际机场"]),
    a("PKX", "Beijing Daxing International Airport", "Beijing", "CN", ["Daxing", "大兴"]),
    a("CAN", "Guangzhou Baiyun International Airport", "Guangzhou", "CN", ["Baiyun", "白云机场"]),
    a("SZX", "Shenzhen Bao'an International Airport", "Shenzhen", "CN", ["Bao'an", "Baoan", "宝安"]),
    a("ICN", "Incheon International Airport", "Seoul", "KR", ["Incheon", "仁川"]),
    a("GMP", "Seoul Gimpo International Airport", "Seoul", "KR", ["Gimpo", "金浦"]),
    a("TPE", "Taiwan Taoyuan International Airport", "Taipei", "TW", ["Taoyuan", "桃园"]),
    a("BKK", "Suvarnabhumi Airport", "Bangkok", "TH", ["Suvarnabhumi", "素万那普"]),
    a("KUL", "Kuala Lumpur International Airport", "Kuala Lumpur", "MY", ["KLIA"]),
    a("DEL", "Indira Gandhi International Airport", "Delhi", "IN", ["Indira Gandhi"]),
    a("BOM", "Chhatrapati Shivaji Maharaj International Airport", "Mumbai", "IN", ["Chhatrapati Shivaji"]),
    a("DXB", "Dubai International Airport", "Dubai", "AE"),
    a("DWC", "Al Maktoum International Airport", "Dubai", "AE", ["Al Maktoum", "Dubai World Central", "迪拜世界中心"]),
    a("DOH", "Hamad International Airport", "Doha", "QA", ["Hamad", "哈马德"]),
    a("IST", "İstanbul Airport", "Istanbul", "TR"),
    a("SAW", "Istanbul Sabiha Gökçen International Airport", "Istanbul", "TR", ["Sabiha Gökçen"]),
    a("CDG", "Charles de Gaulle International Airport", "Paris", "FR", ["Charles de Gaulle", "Roissy", "戴高乐"]),
    a("ORY", "Paris-Orly Airport", "Paris", "FR", ["Orly", "奥利"]),
    a("LGG", "Liège Airport", "Liège", "BE", ["Bierset"]),
    a("BRU", "Brussels Airport", "Brussels", "BE", ["Zaventem"]),
    a("LEJ", "Leipzig/Halle Airport", "Leipzig", "DE", ["Leipzig/Halle", "Leipzig-Halle", "Schkeuditz"]),
    a("MUC", "Munich Airport", "Munich", "DE", ["Franz Josef Strauss"]),
    a("LUX", "Luxembourg-Findel International Airport", "Luxembourg", "LU", ["Findel"]),
    a("MAD", "Adolfo Suárez Madrid–Barajas Airport", "Madrid", "ES", ["Barajas"]),
    a("MXP", "Milan Malpensa International Airport", "Milan", "IT", ["Malpensa"]),
    a("LIN", "Milano Linate Airport", "Milan", "IT", ["Linate", "利纳特"]),
    a("ZRH", "Zürich Airport", "Zurich", "CH", ["Kloten"]),
    a("MIA", "Miami International Airport", "Miami", "US"),
    a("ATL", "Hartsfield Jackson Atlanta International Airport", "Atlanta", "US", ["Hartsfield-Jackson"]),
    a("DFW", "Dallas Fort Worth International Airport", "Dallas", "US"),
    a("ANC", "Ted Stevens Anchorage International Airport", "Anchorage", "US", ["Ted Stevens"]),
    a("YYZ", "Toronto Pearson International Airport", "Toronto", "CA", ["Pearson"]),
    a("GRU", "São Paulo/Guarulhos–Governor André Franco Montoro International Airport", "São Paulo", "BR", ["Guarulhos"]),
    a("EZE", "Ezeiza International Airport - Ministro Pistarini", "Buenos Aires", "AR", ["Ezeiza", "Ministro Pistarini"]),
    a("NBO", "Jomo Kenyatta International Airport", "Nairobi", "KE", ["Jomo Kenyatta"]),
    a("SYD", "Sydney Kingsford Smith International Airport", "Sydney", "AU", ["Kingsford Smith", "Mascot"]),
    a("MEL", "Melbourne Airport", "Melbourne", "AU", ["Tullamarine"]),
  ].map((x) => [x.iata, x]),
);

/** Own keys only: "toString" is not an airport. */
export const isKnownAirport = (code: string): boolean => Object.hasOwn(AIRPORTS, code);

/** Every name that points at an airport: its city's names and its own aliases. */
export function airportNames(iata: string): string[] {
  const ap = isKnownAirport(iata) ? AIRPORTS[iata]! : null;
  return ap ? [...(CITY_NAMES[ap.city] ?? []), ...ap.aliases] : [];
}

/** Name → the airports it points at, and whether it names the airport itself (alias) or only its city. */
export function airportNameIndex(): { name: string; codes: string[]; city: string; specific: boolean }[] {
  const out: { name: string; codes: string[]; city: string; specific: boolean }[] = [];
  for (const [city, names] of Object.entries(CITY_NAMES)) {
    const codes = Object.values(AIRPORTS).filter((ap) => ap.city === city).map((ap) => ap.iata);
    for (const name of names) out.push({ name, codes, city, specific: false });
  }
  for (const ap of Object.values(AIRPORTS)) for (const name of ap.aliases) out.push({ name, codes: [ap.iata], city: ap.city, specific: true });
  return out;
}
