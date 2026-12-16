// Batting-position and bowling-phase profiles. Keyed by player name (must match data/players.js) or by id.
//   bat : batting slots in order of preference  -> OPEN (1-2) | TOP (3) | MID (4-5) | FIN (6-7)
//   bowl: bowling phases in order of preference -> PP (overs 1-6) | MID (7-15) | DEATH (16-20)
//   bs / ws (optional): batting / bowling skill 0-100 (defaults come from rating + role)
//   spin (optional): true for spin-bowling all-rounders;  wk (optional): true for keepers listed under another role
// Anyone not listed falls back to role defaults, so you can fill this in gradually.
module.exports = {
  // Openers
  'Rohit Sharma':        { bat: ['OPEN'] },
  'Virat Kohli':         { bat: ['OPEN', 'TOP'] },
  'Shubman Gill':        { bat: ['OPEN', 'TOP'] },
  'Yashasvi Jaiswal':    { bat: ['OPEN'] },
  'Travis Head':         { bat: ['OPEN'], bowl: ['MID'], ws: 45, spin: true },
  'Abhishek Sharma':     { bat: ['OPEN'], bowl: ['MID'], spin: true },
  'Ruturaj Gaikwad':     { bat: ['OPEN', 'TOP'] },
  'KL Rahul':            { bat: ['OPEN', 'TOP', 'MID'] },
  'Jos Buttler':         { bat: ['OPEN', 'TOP'] },
  'Phil Salt':           { bat: ['OPEN'] },
  'Sai Sudharsan':       { bat: ['OPEN', 'TOP'] },
  'Sanju Samson':        { bat: ['OPEN', 'TOP'] },
  'Sunil Narine':        { bat: ['OPEN'], bowl: ['MID', 'PP'], spin: true, bs: 74 },

  // No. 3 / middle order
  'Suryakumar Yadav':    { bat: ['TOP', 'MID'] },
  'Shreyas Iyer':        { bat: ['TOP', 'MID'] },
  'Rishabh Pant':        { bat: ['MID', 'TOP'] },
  'Tilak Varma':         { bat: ['MID', 'TOP'] },
  'Heinrich Klaasen':    { bat: ['MID', 'FIN'] },
  'Nicholas Pooran':     { bat: ['MID', 'FIN'] },
  'Liam Livingstone':    { bat: ['MID', 'FIN'], bowl: ['MID'], spin: true },

  // Finishers
  'MS Dhoni':            { bat: ['FIN'] },
  'Rinku Singh':         { bat: ['FIN', 'MID'] },
  'Tim David':           { bat: ['FIN'] },
  'Shimron Hetmyer':     { bat: ['FIN'] },
  'Hardik Pandya':       { bat: ['FIN', 'MID'], bowl: ['PP', 'DEATH'] },
  'Andre Russell':       { bat: ['FIN'], bowl: ['DEATH', 'MID'] },
  'Ravindra Jadeja':     { bat: ['FIN', 'MID'], bowl: ['MID'], spin: true },
  'Axar Patel':          { bat: ['MID', 'FIN'], bowl: ['MID', 'PP'], spin: true },
  'Washington Sundar':   { bat: ['FIN'], bowl: ['PP', 'MID'], spin: true },

  // Pace
  'Jasprit Bumrah':      { bowl: ['DEATH', 'PP'] },
  'Arshdeep Singh':      { bowl: ['DEATH', 'PP'] },
  'Mohammed Siraj':      { bowl: ['PP'] },
  'Bhuvneshwar Kumar':   { bowl: ['PP', 'DEATH'] },
  'Mohammed Shami':      { bowl: ['PP'] },
  'Trent Boult':         { bowl: ['PP'] },
  'Mitchell Starc':      { bowl: ['PP', 'DEATH'] },
  'Pat Cummins':         { bowl: ['DEATH', 'PP'], bs: 48 },
  'Harshal Patel':       { bowl: ['DEATH'] },
  'T Natarajan':         { bowl: ['DEATH'] },
  'Matheesha Pathirana': { bowl: ['DEATH'] },

  // Spin
  'Rashid Khan':         { bowl: ['MID'], bs: 52 },
  'Kuldeep Yadav':       { bowl: ['MID'] },
  'Yuzvendra Chahal':    { bowl: ['MID'] },
  'Varun Chakaravarthy': { bowl: ['MID'] },
  'Ravi Bishnoi':        { bowl: ['MID'] },
};
