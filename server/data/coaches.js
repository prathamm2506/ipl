// Support-staff pool: retired international cricketers available as coaches. Edit freely.
//
// Row format: [name, staffRole, nationality, coachRating, feeCr]
//   staffRole:   HEAD (head coach) | BAT (batting coach) | BOWL (bowling coach) | FIELD (fielding coach)
//   coachRating: 0-100 coaching value used by the season model (subjective — tweak to taste)
//   feeCr:       fee for one season in crore, paid from the separate ₹20 Cr staff budget
//
// Keep at least 10 coaches per role (one per franchise) and make sure the 10th-cheapest fee of every role
// adds up to no more than the staff budget — server/engine/coaches.js checks this on start-up.
const ROWS = [
  // ---------- Head coaches ----------
  ['Ricky Ponting', 'HEAD', 'AUS', 95, 9],
  ['Stephen Fleming', 'HEAD', 'NZ', 94, 8],
  ['Mahela Jayawardene', 'HEAD', 'SL', 88, 3],
  ['Rahul Dravid', 'HEAD', 'IND', 87, 3],
  ['Kumar Sangakkara', 'HEAD', 'SL', 86, 2.75],
  ['Ashish Nehra', 'HEAD', 'IND', 85, 2.5],
  ['Anil Kumble', 'HEAD', 'IND', 84, 2.25],
  ['Daniel Vettori', 'HEAD', 'NZ', 82, 2],
  ['Gautam Gambhir', 'HEAD', 'IND', 81, 1.75],
  ['Tom Moody', 'HEAD', 'AUS', 79, 1.5],
  ['Justin Langer', 'HEAD', 'AUS', 77, 1.25],
  ['Andy Flower', 'HEAD', 'ZIM', 75, 1],
  // ---------- Batting coaches ----------
  ['Sachin Tendulkar', 'BAT', 'IND', 95, 8.5],
  ['Brian Lara', 'BAT', 'WI', 94, 7.5],
  ['AB de Villiers', 'BAT', 'SA', 88, 3],
  ['Matthew Hayden', 'BAT', 'AUS', 87, 3],
  ['VVS Laxman', 'BAT', 'IND', 86, 2.75],
  ['Michael Hussey', 'BAT', 'AUS', 85, 2.5],
  ['Jacques Kallis', 'BAT', 'SA', 84, 2.25],
  ['Kevin Pietersen', 'BAT', 'ENG', 82, 2],
  ['Virender Sehwag', 'BAT', 'IND', 81, 1.75],
  ['Hashim Amla', 'BAT', 'SA', 79, 1.5],
  ['Adam Gilchrist', 'BAT', 'AUS', 77, 1.25],
  ['Yuvraj Singh', 'BAT', 'IND', 75, 1],
  // ---------- Bowling coaches ----------
  ['Glenn McGrath', 'BOWL', 'AUS', 95, 8.5],
  ['Wasim Akram', 'BOWL', 'PAK', 94, 7.5],
  ['Lasith Malinga', 'BOWL', 'SL', 88, 3],
  ['Dale Steyn', 'BOWL', 'SA', 87, 3],
  ['Muttiah Muralitharan', 'BOWL', 'SL', 86, 2.75],
  ['Zaheer Khan', 'BOWL', 'IND', 85, 2.5],
  ['Shane Bond', 'BOWL', 'NZ', 84, 2.25],
  ['Brett Lee', 'BOWL', 'AUS', 82, 2],
  ['Harbhajan Singh', 'BOWL', 'IND', 81, 1.75],
  ['Shaun Pollock', 'BOWL', 'SA', 79, 1.5],
  ['Morne Morkel', 'BOWL', 'SA', 77, 1.25],
  ['Dwayne Bravo', 'BOWL', 'WI', 75, 1],
  // ---------- Fielding coaches ----------
  ['Jonty Rhodes', 'FIELD', 'SA', 95, 6],
  ['Mohammad Kaif', 'FIELD', 'IND', 90, 5],
  ['Suresh Raina', 'FIELD', 'IND', 86, 2.5],
  ['Paul Collingwood', 'FIELD', 'ENG', 85, 2.25],
  ['Herschelle Gibbs', 'FIELD', 'SA', 84, 2],
  ['Shane Watson', 'FIELD', 'AUS', 82, 1.75],
  ['Dinesh Karthik', 'FIELD', 'IND', 81, 1.5],
  ['Robin Singh', 'FIELD', 'IND', 79, 1.25],
  ['Ryan ten Doeschate', 'FIELD', 'NED', 77, 1],
  ['James Franklin', 'FIELD', 'NZ', 76, 1],
  ['Albie Morkel', 'FIELD', 'SA', 74, 0.75],
  ['Abhishek Nayar', 'FIELD', 'IND', 72, 0.75],
];
const COACHES = ROWS.map(([name, role, nat, rating, feeCr], i) => ({
  id: i, name, role, nat, overseas: nat !== 'IND', rating, fee: Math.round(feeCr * 100), retired: true,
}));
module.exports = { COACHES };
