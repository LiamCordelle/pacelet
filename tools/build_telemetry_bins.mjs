import { writeFileSync } from 'node:fs';
import { phoneBins } from '../telemetry/src/validation.js';

const bins = phoneBins();
const lines = Object.entries(bins).map(([key, values]) =>
  '  ' + JSON.stringify(key) + ': ' + JSON.stringify(values));
writeFileSync(new URL('../src/pkjs/telemetry_bins.json', import.meta.url),
  '{\n' + lines.join(',\n') + '\n}\n');
