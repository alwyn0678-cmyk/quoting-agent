/**
 * Every customer-visible word of a quote draft, per language. Reviewed, code-owned text: the model only
 * CHOOSES language, formality, intro and closing; it never writes customer-facing prose. Placeholders
 * in braces are filled by code with sanitised, canonical values. Translations are an ASSUMPTION until a
 * native speaker reviews them (ASSUMPTIONS.md H11).
 */
export const LANGUAGES = ["en", "nl", "de", "es", "pt", "zh"] as const;
export type Language = (typeof LANGUAGES)[number];

type Phrases = Record<string, string>;

const en: Phrases = {
  greeting_formal_named: "Dear {name},",
  greeting_formal: "Dear Sir or Madam,",
  greeting_informal_named: "Hello {name},",
  greeting_informal: "Hello,",
  intro_thanks_for_request: "Thank you for your quotation request. Please find our offer below.",
  intro_thanks_for_interest: "Thank you for your interest in our services. Our offer for your shipment is set out below.",
  intro_following_up: "Following up on your enquiry, please find our offer below.",
  closing_questions_welcome: "If you have any questions about this offer, please let us know.",
  closing_look_forward: "We look forward to handling your shipment.",
  closing_book_invite: "To proceed with a booking, simply reply to this email.",
  subject: "Quotation {route}",
  route: "Route", mode: "Mode", cargo: "Cargo", incoterm: "Incoterm", ready: "Cargo ready",
  option: "Option", transit: "approx. {days} days transit", valid_until: "valid until {date}", total: "Total", includes: "Includes",
  transit_one: "approx. 1 day transit",
  air_cargo: "Chargeable weight {chargeable} kg (gross {gross} kg, volume {volume} kg)",
  air_rated_at: "Rated at {kg} kg (higher weight break)",
  fx_note: "{from} amounts converted to {to} at {source} of {date}",
  per_shipment: "per shipment", per_bl: "per B/L",
  assume_general: "Quoted as non-hazardous, non-temperature-controlled general cargo.",
  assume_port: "Port-to-port service; local charges beyond those listed are not included.",
  incoterm_scope_origin: "This quote covers port-to-port transport only: under {incoterm}, collection from the named place and transport to the port of loading are not included.",
  incoterm_scope_delivery: "This quote covers port-to-port transport only: under {incoterm}, on-carriage from the port of discharge and delivery to the named place are not included.",
  incoterm_scope_delivery_duties: "This quote covers port-to-port transport only: under {incoterm}, on-carriage from the port of discharge, delivery to the named place, import clearance, duties and taxes are not included.",
  incoterm_scope_carriage: "This quote covers port-to-port transport only: under {incoterm}, on-carriage from the port of discharge to the named place of destination is not included.",
  assume_airport: "Airport-to-airport service; local charges beyond those listed are not included.",
  incoterm_scope_air_origin: "This quote covers airport-to-airport transport only: under {incoterm}, collection from the named place and transport to the airport of departure are not included.",
  incoterm_scope_air_delivery: "This quote covers airport-to-airport transport only: under {incoterm}, on-carriage from the airport of destination and delivery to the named place are not included.",
  incoterm_scope_air_delivery_duties: "This quote covers airport-to-airport transport only: under {incoterm}, on-carriage from the airport of destination, delivery to the named place, import clearance, duties and taxes are not included.",
  incoterm_scope_air_carriage: "This quote covers airport-to-airport transport only: under {incoterm}, on-carriage from the airport of destination to the named place of destination is not included.",
  incoterm_insurance: "Cargo insurance is not included: under {incoterm} the seller must insure the goods, and this quote covers transport only.",
  terms: "All business is subject to our {terms}.",
  ch_BASE: "Base freight", ch_OF: "Ocean freight", ch_BAF: "Bunker adjustment (BAF)", ch_LSS: "Low-sulphur surcharge", ch_EBS: "Emergency bunker surcharge",
  ch_THC: "Terminal handling", ch_THC_O: "Origin terminal handling", ch_THC_D: "Destination terminal handling",
  ch_ISPS: "Port security (ISPS)", ch_DOC: "Documentation", ch_CFS: "CFS handling", ch_PSS: "Peak season surcharge",
  ch_ETS: "EU ETS surcharge", ch_CAF: "Currency adjustment", ch_GRI: "General rate increase", ch_CUSTOMS: "Customs clearance",
  ch_OTHER: "Other surcharge", ch_MARGIN_FLAT: "Service fee", ch_MARGIN_ADJ: "Minimum service charge",
  ch_AF: "Air freight", ch_MYC: "Fuel surcharge", ch_SCC: "Security surcharge", ch_XRC: "Security screening", ch_AWC: "Air waybill fee",
  fx_source_ecb: "ECB reference rates", fx_source_other: "reference rates",
};

const nl: Phrases = {
  greeting_formal_named: "Geachte {name},",
  greeting_formal: "Geachte heer/mevrouw,",
  greeting_informal_named: "Beste {name},",
  greeting_informal: "Goedendag,",
  intro_thanks_for_request: "Hartelijk dank voor uw offerteaanvraag. Hieronder vindt u onze aanbieding.",
  intro_thanks_for_interest: "Dank voor uw interesse in onze diensten. Onze aanbieding voor uw zending staat hieronder.",
  intro_following_up: "Naar aanleiding van uw aanvraag treft u hieronder onze aanbieding aan.",
  closing_questions_welcome: "Heeft u vragen over deze aanbieding, laat het ons dan weten.",
  closing_look_forward: "Wij verzorgen uw zending graag.",
  closing_book_invite: "Wilt u boeken? Beantwoord dan eenvoudig deze e-mail.",
  subject: "Offerte {route}",
  route: "Route", mode: "Modaliteit", cargo: "Lading", incoterm: "Incoterm", ready: "Lading gereed",
  option: "Optie", transit: "ca. {days} dagen transit", valid_until: "geldig tot {date}", total: "Totaal", includes: "Inclusief",
  transit_one: "ca. 1 dag transit",
  air_cargo: "Belastbaar gewicht {chargeable} kg (bruto {gross} kg, volumegewicht {volume} kg)",
  air_rated_at: "Berekend tegen {kg} kg (hogere gewichtsklasse)",
  fx_note: "Bedragen in {from} omgerekend naar {to} tegen {source} van {date}",
  per_shipment: "per zending", per_bl: "per B/L",
  assume_general: "Geoffreerd als niet-gevaarlijke, niet-temperatuurgevoelige stukgoederen.",
  assume_port: "Port-to-port service; lokale kosten buiten de vermelde posten zijn niet inbegrepen.",
  incoterm_scope_origin: "Deze offerte omvat uitsluitend port-to-port transport: onder {incoterm} zijn het ophalen op de genoemde plaats en het transport naar de laadhaven niet inbegrepen.",
  incoterm_scope_delivery: "Deze offerte omvat uitsluitend port-to-port transport: onder {incoterm} zijn het natransport vanaf de loshaven en de aflevering op de genoemde plaats niet inbegrepen.",
  incoterm_scope_delivery_duties: "Deze offerte omvat uitsluitend port-to-port transport: onder {incoterm} zijn het natransport vanaf de loshaven, de aflevering op de genoemde plaats, de invoerinklaring en de invoerrechten en belastingen niet inbegrepen.",
  incoterm_scope_carriage: "Deze offerte omvat uitsluitend port-to-port transport: onder {incoterm} is het natransport vanaf de loshaven naar de genoemde plaats van bestemming niet inbegrepen.",
  assume_airport: "Airport-to-airport service; lokale kosten buiten de vermelde posten zijn niet inbegrepen.",
  incoterm_scope_air_origin: "Deze offerte omvat uitsluitend airport-to-airport transport: onder {incoterm} zijn het ophalen op de genoemde plaats en het transport naar de luchthaven van vertrek niet inbegrepen.",
  incoterm_scope_air_delivery: "Deze offerte omvat uitsluitend airport-to-airport transport: onder {incoterm} zijn het natransport vanaf de luchthaven van bestemming en de aflevering op de genoemde plaats niet inbegrepen.",
  incoterm_scope_air_delivery_duties: "Deze offerte omvat uitsluitend airport-to-airport transport: onder {incoterm} zijn het natransport vanaf de luchthaven van bestemming, de aflevering op de genoemde plaats, de invoerinklaring en de invoerrechten en belastingen niet inbegrepen.",
  incoterm_scope_air_carriage: "Deze offerte omvat uitsluitend airport-to-airport transport: onder {incoterm} is het natransport vanaf de luchthaven van bestemming naar de genoemde plaats van bestemming niet inbegrepen.",
  incoterm_insurance: "Ladingverzekering is niet inbegrepen: onder {incoterm} moet de verkoper de goederen verzekeren, en deze offerte omvat alleen het transport.",
  terms: "Op al onze werkzaamheden zijn de {terms} van toepassing.",
  ch_BASE: "Basisvracht", ch_OF: "Zeevracht", ch_BAF: "Bunkertoeslag (BAF)", ch_LSS: "Laagzwaveltoeslag", ch_EBS: "Noodbunkertoeslag",
  ch_THC: "Terminal handling", ch_THC_O: "Terminal handling vertrek", ch_THC_D: "Terminal handling bestemming",
  ch_ISPS: "Havenbeveiliging (ISPS)", ch_DOC: "Documentatie", ch_CFS: "CFS-handling", ch_PSS: "Piekseizoentoeslag",
  ch_ETS: "EU ETS-toeslag", ch_CAF: "Valutatoeslag", ch_GRI: "Algemene tariefverhoging", ch_CUSTOMS: "Douane-inklaring",
  ch_OTHER: "Overige toeslag", ch_MARGIN_FLAT: "Servicekosten", ch_MARGIN_ADJ: "Minimale servicekosten",
  ch_AF: "Luchtvracht", ch_MYC: "Brandstoftoeslag", ch_SCC: "Beveiligingstoeslag", ch_XRC: "Veiligheidsscreening", ch_AWC: "Luchtvrachtbriefkosten",
  fx_source_ecb: "ECB-referentiekoersen", fx_source_other: "referentiekoersen",
};

const de: Phrases = {
  greeting_formal_named: "Sehr geehrte/r {name},",
  greeting_formal: "Sehr geehrte Damen und Herren,",
  greeting_informal_named: "Hallo {name},",
  greeting_informal: "Hallo,",
  intro_thanks_for_request: "Vielen Dank für Ihre Angebotsanfrage. Unser Angebot finden Sie unten.",
  intro_thanks_for_interest: "Vielen Dank für Ihr Interesse an unseren Leistungen. Unser Angebot für Ihre Sendung finden Sie unten.",
  intro_following_up: "Bezugnehmend auf Ihre Anfrage finden Sie unser Angebot unten.",
  closing_questions_welcome: "Bei Fragen zu diesem Angebot melden Sie sich gerne.",
  closing_look_forward: "Wir freuen uns darauf, Ihre Sendung abzuwickeln.",
  closing_book_invite: "Für eine Buchung antworten Sie einfach auf diese E-Mail.",
  subject: "Angebot {route}",
  route: "Route", mode: "Verkehrsträger", cargo: "Ladung", incoterm: "Incoterm", ready: "Ladebereit",
  option: "Option", transit: "ca. {days} Tage Transitzeit", valid_until: "gültig bis {date}", total: "Gesamt", includes: "Enthält",
  transit_one: "ca. 1 Tag Transitzeit",
  air_cargo: "Frachtpflichtiges Gewicht {chargeable} kg (brutto {gross} kg, Volumengewicht {volume} kg)",
  air_rated_at: "Berechnet mit {kg} kg (höhere Gewichtsstufe)",
  fx_note: "Beträge in {from} umgerechnet in {to} zu {source} vom {date}",
  per_shipment: "pro Sendung", per_bl: "pro B/L",
  assume_general: "Angeboten als nicht gefährliches, nicht temperaturgeführtes Stückgut.",
  assume_port: "Port-to-port-Leistung; nicht aufgeführte lokale Kosten sind nicht enthalten.",
  incoterm_scope_origin: "Dieses Angebot umfasst nur den Transport von Hafen zu Hafen: Bei {incoterm} sind die Abholung am benannten Ort und der Vorlauf zum Ladehafen nicht enthalten.",
  incoterm_scope_delivery: "Dieses Angebot umfasst nur den Transport von Hafen zu Hafen: Bei {incoterm} sind der Nachlauf ab dem Löschhafen und die Zustellung am benannten Ort nicht enthalten.",
  incoterm_scope_delivery_duties: "Dieses Angebot umfasst nur den Transport von Hafen zu Hafen: Bei {incoterm} sind der Nachlauf ab dem Löschhafen, die Zustellung am benannten Ort, die Einfuhrverzollung sowie Zölle und Steuern nicht enthalten.",
  incoterm_scope_carriage: "Dieses Angebot umfasst nur den Transport von Hafen zu Hafen: Bei {incoterm} ist der Nachlauf ab dem Löschhafen bis zum benannten Bestimmungsort nicht enthalten.",
  assume_airport: "Airport-to-airport-Leistung; nicht aufgeführte lokale Kosten sind nicht enthalten.",
  incoterm_scope_air_origin: "Dieses Angebot umfasst nur den Transport von Flughafen zu Flughafen: Bei {incoterm} sind die Abholung am benannten Ort und der Vorlauf zum Abgangsflughafen nicht enthalten.",
  incoterm_scope_air_delivery: "Dieses Angebot umfasst nur den Transport von Flughafen zu Flughafen: Bei {incoterm} sind der Nachlauf ab dem Bestimmungsflughafen und die Zustellung am benannten Ort nicht enthalten.",
  incoterm_scope_air_delivery_duties: "Dieses Angebot umfasst nur den Transport von Flughafen zu Flughafen: Bei {incoterm} sind der Nachlauf ab dem Bestimmungsflughafen, die Zustellung am benannten Ort, die Einfuhrverzollung sowie Zölle und Steuern nicht enthalten.",
  incoterm_scope_air_carriage: "Dieses Angebot umfasst nur den Transport von Flughafen zu Flughafen: Bei {incoterm} ist der Nachlauf ab dem Bestimmungsflughafen bis zum benannten Bestimmungsort nicht enthalten.",
  incoterm_insurance: "Eine Transportversicherung ist nicht enthalten: Bei {incoterm} muss der Verkäufer die Ware versichern, und dieses Angebot umfasst nur den Transport.",
  terms: "Alle Geschäfte unterliegen unseren {terms}.",
  ch_BASE: "Grundfracht", ch_OF: "Seefracht", ch_BAF: "Bunkerzuschlag (BAF)", ch_LSS: "Niedrigschwefelzuschlag", ch_EBS: "Notfall-Bunkerzuschlag",
  ch_THC: "Terminal Handling", ch_THC_O: "Terminal Handling Abgang", ch_THC_D: "Terminal Handling Bestimmung",
  ch_ISPS: "Hafensicherheit (ISPS)", ch_DOC: "Dokumentation", ch_CFS: "CFS-Handling", ch_PSS: "Hochsaisonzuschlag",
  ch_ETS: "EU-ETS-Zuschlag", ch_CAF: "Währungszuschlag", ch_GRI: "Allgemeine Ratenerhöhung", ch_CUSTOMS: "Verzollung",
  ch_OTHER: "Sonstiger Zuschlag", ch_MARGIN_FLAT: "Servicegebühr", ch_MARGIN_ADJ: "Mindest-Servicegebühr",
  ch_AF: "Luftfracht", ch_MYC: "Treibstoffzuschlag", ch_SCC: "Sicherheitszuschlag", ch_XRC: "Sicherheitskontrolle", ch_AWC: "Luftfrachtbriefgebühr",
  fx_source_ecb: "EZB-Referenzkursen", fx_source_other: "Referenzkursen",
};

const es: Phrases = {
  greeting_formal_named: "Estimado/a {name}:",
  greeting_formal: "Estimados señores:",
  greeting_informal_named: "Hola, {name}:",
  greeting_informal: "Hola:",
  intro_thanks_for_request: "Gracias por su solicitud de cotización. A continuación encontrará nuestra oferta.",
  intro_thanks_for_interest: "Gracias por su interés en nuestros servicios. Nuestra oferta para su envío figura a continuación.",
  intro_following_up: "En relación con su consulta, le enviamos nuestra oferta a continuación.",
  closing_questions_welcome: "Si tiene alguna pregunta sobre esta oferta, no dude en indicárnoslo.",
  closing_look_forward: "Será un placer gestionar su envío.",
  closing_book_invite: "Para reservar, simplemente responda a este correo.",
  subject: "Cotización {route}",
  route: "Ruta", mode: "Modalidad", cargo: "Carga", incoterm: "Incoterm", ready: "Carga lista",
  option: "Opción", transit: "aprox. {days} días de tránsito", valid_until: "válida hasta {date}", total: "Total", includes: "Incluye",
  transit_one: "aprox. 1 día de tránsito",
  air_cargo: "Peso tasable {chargeable} kg (bruto {gross} kg, peso volumétrico {volume} kg)",
  air_rated_at: "Tarificado a {kg} kg (tramo de peso superior)",
  fx_note: "Importes en {from} convertidos a {to} según {source} del {date}",
  per_shipment: "por envío", per_bl: "por B/L",
  assume_general: "Cotizado como carga general no peligrosa y sin control de temperatura.",
  assume_port: "Servicio puerto a puerto; no se incluyen cargos locales distintos de los indicados.",
  incoterm_scope_origin: "Esta cotización cubre solo el transporte puerto a puerto: con {incoterm}, la recogida en el lugar convenido y el transporte hasta el puerto de carga no están incluidos.",
  incoterm_scope_delivery: "Esta cotización cubre solo el transporte puerto a puerto: con {incoterm}, el transporte desde el puerto de descarga y la entrega en el lugar convenido no están incluidos.",
  incoterm_scope_delivery_duties: "Esta cotización cubre solo el transporte puerto a puerto: con {incoterm}, el transporte desde el puerto de descarga, la entrega en el lugar convenido, el despacho de importación, los aranceles y los impuestos no están incluidos.",
  incoterm_scope_carriage: "Esta cotización cubre solo el transporte puerto a puerto: con {incoterm}, el transporte desde el puerto de descarga hasta el lugar de destino convenido no está incluido.",
  assume_airport: "Servicio aeropuerto a aeropuerto; no se incluyen cargos locales distintos de los indicados.",
  incoterm_scope_air_origin: "Esta cotización cubre solo el transporte aeropuerto a aeropuerto: con {incoterm}, la recogida en el lugar convenido y el transporte hasta el aeropuerto de salida no están incluidos.",
  incoterm_scope_air_delivery: "Esta cotización cubre solo el transporte aeropuerto a aeropuerto: con {incoterm}, el transporte desde el aeropuerto de destino y la entrega en el lugar convenido no están incluidos.",
  incoterm_scope_air_delivery_duties: "Esta cotización cubre solo el transporte aeropuerto a aeropuerto: con {incoterm}, el transporte desde el aeropuerto de destino, la entrega en el lugar convenido, el despacho de importación, los aranceles y los impuestos no están incluidos.",
  incoterm_scope_air_carriage: "Esta cotización cubre solo el transporte aeropuerto a aeropuerto: con {incoterm}, el transporte desde el aeropuerto de destino hasta el lugar de destino convenido no está incluido.",
  incoterm_insurance: "El seguro de la mercancía no está incluido: con {incoterm} el vendedor debe asegurar la mercancía, y esta cotización cubre solo el transporte.",
  terms: "Todas las operaciones están sujetas a nuestras {terms}.",
  ch_BASE: "Flete base", ch_OF: "Flete marítimo", ch_BAF: "Recargo por combustible (BAF)", ch_LSS: "Recargo bajo azufre", ch_EBS: "Recargo de emergencia por combustible",
  ch_THC: "Manipulación en terminal", ch_THC_O: "Manipulación en terminal de origen", ch_THC_D: "Manipulación en terminal de destino",
  ch_ISPS: "Seguridad portuaria (ISPS)", ch_DOC: "Documentación", ch_CFS: "Manipulación CFS", ch_PSS: "Recargo de temporada alta",
  ch_ETS: "Recargo EU ETS", ch_CAF: "Ajuste por divisa", ch_GRI: "Incremento general de tarifas", ch_CUSTOMS: "Despacho aduanero",
  ch_OTHER: "Otro recargo", ch_MARGIN_FLAT: "Cargo por servicio", ch_MARGIN_ADJ: "Cargo mínimo por servicio",
  ch_AF: "Flete aéreo", ch_MYC: "Recargo por combustible", ch_SCC: "Recargo de seguridad", ch_XRC: "Inspección de seguridad", ch_AWC: "Cargo por guía aérea",
  fx_source_ecb: "los tipos de referencia del BCE", fx_source_other: "tipos de referencia",
};

const pt: Phrases = {
  greeting_formal_named: "Prezado(a) {name},",
  greeting_formal: "Prezados senhores,",
  greeting_informal_named: "Olá, {name},",
  greeting_informal: "Olá,",
  intro_thanks_for_request: "Obrigado pela sua solicitação de cotação. Segue abaixo a nossa proposta.",
  intro_thanks_for_interest: "Obrigado pelo seu interesse nos nossos serviços. A nossa proposta para o seu embarque segue abaixo.",
  intro_following_up: "Em seguimento à sua consulta, segue abaixo a nossa proposta.",
  closing_questions_welcome: "Se tiver dúvidas sobre esta proposta, por favor nos informe.",
  closing_look_forward: "Teremos prazer em cuidar do seu embarque.",
  closing_book_invite: "Para efetuar a reserva, basta responder a este e-mail.",
  subject: "Cotação {route}",
  route: "Rota", mode: "Modal", cargo: "Carga", incoterm: "Incoterm", ready: "Carga pronta",
  option: "Opção", transit: "aprox. {days} dias de trânsito", valid_until: "válida até {date}", total: "Total", includes: "Inclui",
  transit_one: "aprox. 1 dia de trânsito",
  air_cargo: "Peso taxável {chargeable} kg (bruto {gross} kg, peso volumétrico {volume} kg)",
  air_rated_at: "Tarifado a {kg} kg (faixa de peso superior)",
  fx_note: "Valores em {from} convertidos para {to} pelas {source} de {date}",
  per_shipment: "por embarque", per_bl: "por B/L",
  assume_general: "Cotado como carga geral não perigosa e sem controle de temperatura.",
  assume_port: "Serviço porto a porto; taxas locais além das listadas não estão incluídas.",
  incoterm_scope_origin: "Esta cotação cobre apenas o transporte porto a porto: no {incoterm}, a coleta no local designado e o transporte até o porto de embarque não estão incluídos.",
  incoterm_scope_delivery: "Esta cotação cobre apenas o transporte porto a porto: no {incoterm}, o transporte a partir do porto de descarga e a entrega no local designado não estão incluídos.",
  incoterm_scope_delivery_duties: "Esta cotação cobre apenas o transporte porto a porto: no {incoterm}, o transporte a partir do porto de descarga, a entrega no local designado, o desembaraço de importação, os direitos e os impostos não estão incluídos.",
  incoterm_scope_carriage: "Esta cotação cobre apenas o transporte porto a porto: no {incoterm}, o transporte a partir do porto de descarga até o local de destino designado não está incluído.",
  assume_airport: "Serviço aeroporto a aeroporto; taxas locais além das listadas não estão incluídas.",
  incoterm_scope_air_origin: "Esta cotação cobre apenas o transporte aeroporto a aeroporto: no {incoterm}, a coleta no local designado e o transporte até o aeroporto de partida não estão incluídos.",
  incoterm_scope_air_delivery: "Esta cotação cobre apenas o transporte aeroporto a aeroporto: no {incoterm}, o transporte a partir do aeroporto de destino e a entrega no local designado não estão incluídos.",
  incoterm_scope_air_delivery_duties: "Esta cotação cobre apenas o transporte aeroporto a aeroporto: no {incoterm}, o transporte a partir do aeroporto de destino, a entrega no local designado, o desembaraço de importação, os direitos e os impostos não estão incluídos.",
  incoterm_scope_air_carriage: "Esta cotação cobre apenas o transporte aeroporto a aeroporto: no {incoterm}, o transporte a partir do aeroporto de destino até o local de destino designado não está incluído.",
  incoterm_insurance: "O seguro da carga não está incluído: no {incoterm} o vendedor deve segurar a mercadoria, e esta cotação cobre apenas o transporte.",
  terms: "Todas as operações estão sujeitas às nossas {terms}.",
  ch_BASE: "Frete básico", ch_OF: "Frete marítimo", ch_BAF: "Ajuste de combustível (BAF)", ch_LSS: "Sobretaxa de baixo enxofre", ch_EBS: "Sobretaxa emergencial de combustível",
  ch_THC: "Movimentação no terminal", ch_THC_O: "Movimentação no terminal de origem", ch_THC_D: "Movimentação no terminal de destino",
  ch_ISPS: "Segurança portuária (ISPS)", ch_DOC: "Documentação", ch_CFS: "Manuseio CFS", ch_PSS: "Sobretaxa de alta temporada",
  ch_ETS: "Sobretaxa EU ETS", ch_CAF: "Ajuste cambial", ch_GRI: "Aumento geral de tarifas", ch_CUSTOMS: "Desembaraço aduaneiro",
  ch_OTHER: "Outra sobretaxa", ch_MARGIN_FLAT: "Taxa de serviço", ch_MARGIN_ADJ: "Taxa mínima de serviço",
  ch_AF: "Frete aéreo", ch_MYC: "Sobretaxa de combustível", ch_SCC: "Sobretaxa de segurança", ch_XRC: "Inspeção de segurança", ch_AWC: "Taxa de conhecimento aéreo",
  fx_source_ecb: "taxas de referência do BCE", fx_source_other: "taxas de referência",
};

const zh: Phrases = {
  greeting_formal_named: "尊敬的{name}：",
  greeting_formal: "尊敬的客户：",
  greeting_informal_named: "{name}，您好：",
  greeting_informal: "您好：",
  intro_thanks_for_request: "感谢您的询价，以下是我们的报价。",
  intro_thanks_for_interest: "感谢您对我们服务的关注，您货物的报价如下。",
  intro_following_up: "关于您的询价，现将我们的报价发送如下。",
  closing_questions_welcome: "如对本报价有任何疑问，请随时告知。",
  closing_look_forward: "期待为您安排运输。",
  closing_book_invite: "如需订舱，请直接回复本邮件。",
  subject: "报价 {route}",
  route: "航线", mode: "运输方式", cargo: "货物", incoterm: "贸易术语", ready: "货好时间",
  option: "方案", transit: "运输时间约 {days} 天", valid_until: "有效期至 {date}", total: "合计", includes: "包含",
  transit_one: "运输时间约 1 天",
  air_cargo: "计费重量 {chargeable} kg（毛重 {gross} kg，体积重 {volume} kg）",
  air_rated_at: "按 {kg} kg 计费（更高重量等级）",
  fx_note: "{from} 金额按 {source}（{date}）折算为 {to}",
  per_shipment: "每票", per_bl: "每份提单",
  assume_general: "按非危险品、非温控普通货物报价。",
  assume_port: "港到港服务；未列明的当地费用不包含在内。",
  incoterm_scope_origin: "本报价仅含港到港运输：按{incoterm}条款，指定地点提货及至装货港的运输不包含在内。",
  incoterm_scope_delivery: "本报价仅含港到港运输：按{incoterm}条款，卸货港之后的运输及指定地点的交货不包含在内。",
  incoterm_scope_delivery_duties: "本报价仅含港到港运输：按{incoterm}条款，卸货港之后的运输、指定地点的交货、进口清关以及关税和税费不包含在内。",
  incoterm_scope_carriage: "本报价仅含港到港运输：按{incoterm}条款，卸货港至指定目的地的运输不包含在内。",
  assume_airport: "机场到机场服务；未列明的当地费用不包含在内。",
  incoterm_scope_air_origin: "本报价仅含机场到机场运输：按{incoterm}条款，指定地点提货及至始发机场的运输不包含在内。",
  incoterm_scope_air_delivery: "本报价仅含机场到机场运输：按{incoterm}条款，目的机场之后的运输及指定地点的交货不包含在内。",
  incoterm_scope_air_delivery_duties: "本报价仅含机场到机场运输：按{incoterm}条款，目的机场之后的运输、指定地点的交货、进口清关以及关税和税费不包含在内。",
  incoterm_scope_air_carriage: "本报价仅含机场到机场运输：按{incoterm}条款，目的机场至指定目的地的运输不包含在内。",
  incoterm_insurance: "本报价不含货物保险：按{incoterm}条款，卖方须为货物投保，本报价仅含运输。",
  terms: "所有业务均适用我们的{terms}。",
  ch_BASE: "基本运费", ch_OF: "海运费", ch_BAF: "燃油附加费 (BAF)", ch_LSS: "低硫附加费", ch_EBS: "紧急燃油附加费",
  ch_THC: "码头操作费", ch_THC_O: "起运港码头操作费", ch_THC_D: "目的港码头操作费",
  ch_ISPS: "港口安保费 (ISPS)", ch_DOC: "文件费", ch_CFS: "拼箱站操作费", ch_PSS: "旺季附加费",
  ch_ETS: "欧盟碳排放附加费", ch_CAF: "货币调整费", ch_GRI: "综合运价上调", ch_CUSTOMS: "报关费",
  ch_OTHER: "其他附加费", ch_MARGIN_FLAT: "服务费", ch_MARGIN_ADJ: "最低服务费",
  ch_AF: "空运费", ch_MYC: "燃油附加费", ch_SCC: "安全附加费", ch_XRC: "安检费", ch_AWC: "航空运单费",
  fx_source_ecb: "欧洲央行参考汇率", fx_source_other: "参考汇率",
};

export const PHRASES: Readonly<Record<Language, Phrases>> = { en, nl, de, es, pt, zh };

/** Air codes (P1b): AF air freight; IATA Res. 600a other-charge codes with the "due carrier" suffix —
 *  MYC fuel, SCC security, AWC air waybill fee — and XRC screening (Lufthansa's XR code; ASSUMPTIONS.md K25). */
const KNOWN_CHARGES = new Set(["OF", "BAF", "LSS", "EBS", "THC_O", "THC_D", "ISPS", "DOC", "CFS", "PSS", "ETS", "CAF", "GRI", "CUSTOMS", "MARGIN_FLAT", "MARGIN_ADJ", "AF", "MYC", "SCC", "XRC", "AWC"]);

/**
 * Phrase key for a tariff charge code — the customer never sees tariff free text. A legacy THC code
 * that names a port of the lane ("THC_RTM" on NLRTM → USNYC: a token equal to the UN/LOCODE or its
 * 3-letter location part) is origin or destination handling; otherwise, or if it names both ends,
 * the neutral "Terminal handling" (ASSUMPTIONS.md H16).
 */
export function chargeKey(code: string, lane?: { origin: string; destination: string }): string {
  const c = code.toUpperCase();
  if (KNOWN_CHARGES.has(c)) return `ch_${c}`;
  if (c.startsWith("THC")) {
    if (lane) {
      const tokens = c.slice(3).split(/[^A-Z0-9]+/).filter(Boolean);
      const names = (locode: string) => tokens.some((t) => t === locode.toUpperCase() || (locode.length === 5 && t === locode.slice(2).toUpperCase()));
      const atOrigin = names(lane.origin);
      const atDestination = names(lane.destination);
      if (atOrigin !== atDestination) return atOrigin ? "ch_THC_O" : "ch_THC_D";
    }
    return "ch_THC";
  }
  if (c.startsWith("BASE")) return "ch_BASE";
  if (c.startsWith("EXPORT_CUSTOMS") || c.startsWith("CUSTOMS")) return "ch_CUSTOMS";
  return "ch_OTHER";
}

export function phrase(language: Language, key: string, vars: Record<string, string> = {}): string {
  const dict = PHRASES[language];
  if (!dict) throw new Error(`unsupported language '${String(language)}'`);
  const template = dict[key] ?? PHRASES.en[key];
  if (template === undefined) throw new Error(`missing phrase key '${key}'`);
  return template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
}
