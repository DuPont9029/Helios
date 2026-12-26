// Feste: nei loro giorni la scritta HELIOS della home ha una decorazione (styles/holidays.css). Vale la data del dispositivo.
const DAYS = {
  "12-24": ["christmas", "Merry Christmas!"],
  "12-25": ["christmas", "Merry Christmas!"],
  "12-31": ["newyear", "Happy New Year!"],
  "1-1": ["newyear", "Happy New Year!"],
  "1-6": ["befana", "Happy Epiphany!"],
  "4-25": ["liberation", "Italian Liberation Day"],
  "6-2": ["republic", "Italian Republic Day"],
  "10-14": ["birthday", "Happy birthday, Helios!"],
};

/** Festa del giorno: { id, title }, o null. */
export function holiday(d = new Date()) {
  const day = DAYS[`${d.getMonth() + 1}-${d.getDate()}`];
  return day ? { id: day[0], title: day[1] } : null;
}
