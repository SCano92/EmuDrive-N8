// Los mappers que tiene EmuDrive, uno por línea.
const path = require('path'); const SRC = path.join(__dirname, '..', 'src');
const { MAPPERS } = require(path.join(SRC, 'mappers')); require(path.join(SRC, 'n8'));
console.log(Object.keys(MAPPERS).map(Number).filter(n => typeof MAPPERS[n] === 'function').sort((a, b) => a - b).join('\n'));
