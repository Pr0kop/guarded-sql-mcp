export const FEMALE_FIRST_NAMES: readonly string[] = [
  'Anna', 'Maria', 'Katarzyna', 'Małgorzata', 'Agnieszka', 'Barbara', 'Ewa', 'Krystyna', 'Elżbieta', 'Magdalena',
  'Joanna', 'Zofia', 'Monika', 'Teresa', 'Danuta', 'Halina', 'Irena', 'Beata', 'Dorota', 'Renata',
  'Aleksandra', 'Natalia', 'Paulina', 'Marta', 'Justyna', 'Wanda', 'Grażyna', 'Jolanta', 'Urszula', 'Alicja',
];

export const MALE_FIRST_NAMES: readonly string[] = [
  'Jan', 'Piotr', 'Krzysztof', 'Andrzej', 'Tomasz', 'Paweł', 'Michał', 'Marcin', 'Stanisław', 'Jakub',
  'Adam', 'Marek', 'Łukasz', 'Grzegorz', 'Mateusz', 'Wojciech', 'Mariusz', 'Dariusz', 'Zbigniew', 'Jerzy',
  'Rafał', 'Robert', 'Kazimierz', 'Henryk', 'Ryszard', 'Tadeusz', 'Janusz', 'Józef', 'Bartosz', 'Szymon',
];

/** Gendered surnames carry both forms; invariant ones repeat the same value. */
export const SURNAMES: readonly { male: string; female: string }[] = [
  { male: 'Kowalski', female: 'Kowalska' },
  { male: 'Wiśniewski', female: 'Wiśniewska' },
  { male: 'Dąbrowski', female: 'Dąbrowska' },
  { male: 'Lewandowski', female: 'Lewandowska' },
  { male: 'Zieliński', female: 'Zielińska' },
  { male: 'Szymański', female: 'Szymańska' },
  { male: 'Kamiński', female: 'Kamińska' },
  { male: 'Jankowski', female: 'Jankowska' },
  { male: 'Jabłoński', female: 'Jabłońska' },
  { male: 'Nowicki', female: 'Nowicka' },
  { male: 'Malicki', female: 'Malicka' },
  { male: 'Bielecki', female: 'Bielecka' },
  { male: 'Górecki', female: 'Górecka' },
  { male: 'Lisiecki', female: 'Lisiecka' },
  { male: 'Chmielecki', female: 'Chmielecka' },
  { male: 'Nowak', female: 'Nowak' },
  { male: 'Wójcik', female: 'Wójcik' },
  { male: 'Kowalczyk', female: 'Kowalczyk' },
  { male: 'Kaczmarek', female: 'Kaczmarek' },
  { male: 'Mazur', female: 'Mazur' },
  { male: 'Woźniak', female: 'Woźniak' },
  { male: 'Krawczyk', female: 'Krawczyk' },
  { male: 'Piotrowski', female: 'Piotrowska' },
  { male: 'Grabowski', female: 'Grabowska' },
  { male: 'Pawłowski', female: 'Pawłowska' },
];

export const STREETS: readonly string[] = [
  'Lipowa', 'Polna', 'Leśna', 'Słoneczna', 'Krótka', 'Szkolna', 'Ogrodowa', 'Kwiatowa', 'Brzozowa', 'Łąkowa',
  'Spacerowa', 'Klonowa', 'Wiosenna', 'Cicha', 'Długa', 'Parkowa',
];

export const CITIES: readonly string[] = [
  'Warszawa', 'Kraków', 'Katowice', 'Gdańsk', 'Wrocław', 'Poznań', 'Łódź', 'Lublin', 'Szczecin', 'Białystok',
  'Rzeszów', 'Opole',
];

export const PHONE_PREFIXES: readonly string[] = ['50', '51', '53', '57', '60', '66', '69', '72', '73', '78', '79', '88'];

export const EVENT_TITLES: readonly string[] = [
  'Annual meeting', 'Open day', 'Autumn workshop', 'Spring walk', 'Charity picnic', 'Board briefing', 'Photo trip',
  'Members evening',
];

export const EVENT_DESCRIPTIONS: readonly string[] = [
  'A relaxed gathering for members and friends.',
  'Bring a warm jacket and good humour.',
  'A guided programme with time for questions and conversation.',
  'Light refreshments will be provided.',
  'Newcomers are especially welcome.',
  'A short programme followed by an informal chat.',
];
