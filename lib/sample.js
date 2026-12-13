'use strict';
// A made-up practice: three sites, twelve radiologists, no patient data. Names are invented.
const ROSTER = `Radiologist,Subspecialty,Sites,Modalities,Shift start,Shift end,Days
Dr. Amara Okafor,Body,Harbor General; Northside Medical,CT; MR; US,07:00,17:00,Mon-Fri
Dr. Ben Hollis,Body,Harbor General; Northside Medical; Valley Imaging,CT; MR; US; XR,08:00,18:00,Mon-Fri
Dr. Priya Patel,Breast,Valley Imaging; Harbor General,MG; US,07:00,19:00,Mon-Fri
Dr. Marcus Reyes,Neuro,Harbor General; Northside Medical,CT; MR,07:00,17:00,Mon-Fri
Dr. Lena Fischer,Neuro,Northside Medical,CT; MR,10:00,20:00,Mon-Fri
Dr. Sam Whitaker,MSK,Valley Imaging; Northside Medical,MR; XR,08:00,17:00,Mon-Fri
Dr. Grace Lin,General,Harbor General; Northside Medical; Valley Imaging,CT; MR; XR; US,15:00,23:00,Mon-Fri
Dr. Omar Haddad,General (nights),Harbor General; Northside Medical,CT; XR; US,22:00,08:00,All
Dr. Julia Mendes,General,Harbor General; Northside Medical,CT; XR; US,08:00,20:00,Sat-Sun
Dr. Kevin Osei,IR and Body,Harbor General,CT; US,07:00,15:00,Mon-Fri
Dr. Hannah Stroud,Breast,Valley Imaging,MG,08:00,14:00,Sat-Sun
Dr. Victor Nakamura,Pediatrics,Northside Medical,XR; US,07:00,19:00,Mon-Fri
`;

const NOTES = `Harbor General ED is open 24/7. CT, XR and US from the ED need a reader around the clock, every day.
Anything from the Harbor ED is STAT.
Northside needs MR read 24/7 because of the stroke program.
Northside inpatient CT and XR need coverage all day, every day.
Valley Imaging is outpatient only: MR, XR, US and mammo on weekdays 7am to 7pm, plus Saturday mornings 8 to 2 for mammo.
Dr. Patel reads breast only until 6pm.
Dr. Lin is credentialed for MR but should not be given MR studies.
Dr. Osei is in IR procedures most mornings, so don't count on him for reads before noon.
Screening mammo at Valley is routine. Diagnostic mammo there is urgent.
Northside wants a second read option for overnight neuro CT, details TBD with Dr. Fischer.
`;

// What a careful reader makes of NOTES. Used when no model is set, so the page shows a full result on the sample.
const READING = {
  summary: 'Harbor ED and Northside MR need round-the-clock readers. The roster leaves Northside MR uncovered overnight and on weekends, and both hospitals have no CT, XR or US reader from 20:00 to 22:00 on weekends.',
  needs: [
    { site: 'Harbor General', modalities: ['CT', 'XR', 'US'], from: 0, to: 24, days: 'all', line: 1 },
    { site: 'Northside Medical', modalities: ['MR'], from: 0, to: 24, days: 'all', line: 3 },
    { site: 'Northside Medical', modalities: ['CT', 'XR'], from: 0, to: 24, days: 'all', line: 4 },
    { site: 'Valley Imaging', modalities: ['MR', 'XR', 'US', 'MG'], from: 7, to: 19, days: 'weekday', line: 5 },
    { site: 'Valley Imaging', modalities: ['MG'], from: 8, to: 14, days: 'weekend', line: 5 },
  ],
  limits: [
    { radiologist: 'Dr. Patel', type: 'only', modalities: ['MG', 'US'], from: 7, to: 18, days: 'weekday', line: 6 },
    { radiologist: 'Dr. Lin', type: 'not', modalities: ['MR'], line: 7 },
    { radiologist: 'Dr. Osei', type: 'not', modalities: ['*'], from: 0, to: 12, line: 8 },
  ],
  priorities: [
    { site: 'Harbor General', setting: 'ED', modality: '*', priority: 'STAT', line: 2 },
    { site: 'Valley Imaging', modality: 'MG', priority: 'routine', detail: 'screening', line: 9 },
    { site: 'Valley Imaging', modality: 'MG', priority: 'urgent', detail: 'diagnostic', line: 9 },
  ],
  questions: [
    { question: 'Does "breast only" for Dr. Patel include breast ultrasound, or mammography only? I assumed both.', line: 6 },
    { question: 'Valley mammo is on Saturday mornings. Should Sunday be treated the same, or closed?', line: 5 },
    { question: 'Who gives the overnight second read on neuro CT at Northside, and should it route to Dr. Fischer the next morning?', line: 10 },
  ],
};

module.exports = { ROSTER, NOTES, READING };
