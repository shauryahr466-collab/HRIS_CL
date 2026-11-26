import NepaliDate from 'nepali-date-converter';

const MONTHS = ['Baishakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];

export function adToBs(dateISO: string): string {
  try {
    return new NepaliDate(new Date(`${dateISO}T00:00:00`)).format('YYYY-MM-DD');
  } catch {
    return '';
  }
}

export function bsMonthLabel(dateISO: string): string {
  try {
    const nd = new NepaliDate(new Date(`${dateISO}T00:00:00`));
    return `${MONTHS[nd.getMonth()]} ${nd.getYear()}`;
  } catch {
    return '';
  }
}

export function bsDateLabel(dateISO: string): string {
  const bs = adToBs(dateISO);
  if (!bs) return '';
  const [y, m, d] = bs.split('-');
  return `${MONTHS[Number(m) - 1]} ${Number(d)}, ${y}`;
}
