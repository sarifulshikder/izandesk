// Starter Bangladesh administrative location data for subscriber address cascading dropdowns.
// Structure: District -> Upazilas -> Thanas -> Wards -> Villages.
// Extend this file with your service-area data. Values are stored as names in subscriber text fields.

export type BdVillage = string;
export type BdWard = { name: string; villages?: BdVillage[] };
export type BdThana = { name: string; wards?: BdWard[] };
export type BdUpazila = { name: string; thanas?: BdThana[] };
export type BdDistrict = { name: string; upazilas?: BdUpazila[] };

export const BD_LOCATION_DATA: BdDistrict[] = [
  {
    name: 'Khulna',
    upazilas: [
      {
        name: 'Batiaghata',
        thanas: [
          {
            name: 'Batiaghata',
            wards: [
              { name: '01', villages: ['Batiaghata', 'Jalma'] },
              { name: '02', villages: ['Gangarampur'] },
              { name: '03', villages: ['Baliadanga'] },
              { name: '04', villages: ['Mathavanga', 'Labonchora'] },
              { name: '05', villages: ['Surkhali'] },
              { name: '06', villages: ['Bhandarkote'] },
              { name: '07', villages: ['Amirpur'] },
            ],
          },
          {
            name: 'Labonchora',
            wards: [
              { name: '01' },
              { name: '02' },
              { name: '03' },
              { name: '04', villages: ['Mathavanga'] },
              { name: '05' },
            ],
          },
        ],
      },
      {
        name: 'Dacope',
        thanas: [
          { name: 'Dacope', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
      {
        name: 'Dighalia',
        thanas: [
          { name: 'Dighalia', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
      {
        name: 'Dumuria',
        thanas: [
          { name: 'Dumuria', wards: [{ name: '01' }, { name: '02' }, { name: '03' }, { name: '04' }] },
        ],
      },
      {
        name: 'Koyra',
        thanas: [
          { name: 'Koyra', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
      {
        name: 'Paikgachha',
        thanas: [
          { name: 'Paikgachha', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
      {
        name: 'Phultala',
        thanas: [
          { name: 'Phultala', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
      {
        name: 'Rupsha',
        thanas: [
          { name: 'Rupsha', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
      {
        name: 'Terokhada',
        thanas: [
          { name: 'Terokhada', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
      {
        name: 'Khulna Sadar',
        thanas: [
          { name: 'Khalishpur', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
          { name: 'Khan Jahan Ali', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
          { name: 'Daulatpur', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
          { name: 'Sonadanga', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
          { name: 'Labanchara', wards: [{ name: '01' }, { name: '02' }, { name: '03' }, { name: '04' }] },
          { name: 'Harintana', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] },
        ],
      },
    ],
  },
  {
    name: 'Bagerhat',
    upazilas: [
      { name: 'Bagerhat Sadar', thanas: [{ name: 'Bagerhat Sadar', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Fakirhat', thanas: [{ name: 'Fakirhat', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Mongla', thanas: [{ name: 'Mongla', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Morrelganj', thanas: [{ name: 'Morrelganj', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Rampal', thanas: [{ name: 'Rampal', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
    ],
  },
  {
    name: 'Jashore',
    upazilas: [
      { name: 'Jashore Sadar', thanas: [{ name: 'Kotwali', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Abhaynagar', thanas: [{ name: 'Abhaynagar', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Jhikargachha', thanas: [{ name: 'Jhikargachha', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
    ],
  },
  {
    name: 'Satkhira',
    upazilas: [
      { name: 'Satkhira Sadar', thanas: [{ name: 'Satkhira Sadar', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Debhata', thanas: [{ name: 'Debhata', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Tala', thanas: [{ name: 'Tala', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
    ],
  },
  {
    name: 'Dhaka',
    upazilas: [
      { name: 'Dhanmondi', thanas: [{ name: 'Dhanmondi', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Gulshan', thanas: [{ name: 'Gulshan', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Mirpur', thanas: [{ name: 'Mirpur', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
      { name: 'Savar', thanas: [{ name: 'Savar', wards: [{ name: '01' }, { name: '02' }, { name: '03' }] }] },
    ],
  },
];

export function findDistrict(name: string) {
  const n = norm(name); return BD_LOCATION_DATA.find(d => norm(d.name) === n);
}
export function findUpazila(district: string, name: string) {
  const n = norm(name); return findDistrict(district)?.upazilas?.find(u => norm(u.name) === n);
}
export function findThana(district: string, upazila: string, name: string) {
  const n = norm(name); return findUpazila(district, upazila)?.thanas?.find(t => norm(t.name) === n);
}
export function findWard(district: string, upazila: string, thana: string, name: string) {
  const n = norm(name); return findThana(district, upazila, thana)?.wards?.find(w => norm(w.name) === n);
}
export function listDistricts() { return BD_LOCATION_DATA.map(d => d.name); }
export function listUpazilas(district: string) { return findDistrict(district)?.upazilas?.map(u => u.name) || []; }
export function listThanas(district: string, upazila: string) { return findUpazila(district, upazila)?.thanas?.map(t => t.name) || []; }
export function listWards(district: string, upazila: string, thana: string) { return findThana(district, upazila, thana)?.wards?.map(w => w.name) || []; }
export function listVillages(district: string, upazila: string, thana: string, ward: string) {
  return findWard(district, upazila, thana, ward)?.villages || [];
}

function norm(v: string) { return String(v || '').trim().toLowerCase(); }

export function matchLocationOption(options: string[], value: string) {
  const n = norm(value);
  if (!n) return '';
  return options.find(o => norm(o) === n)
    || options.find(o => norm(o).replace(/[^a-z0-9]/g, '') === n.replace(/[^a-z0-9]/g, ''))
    || '';
}
