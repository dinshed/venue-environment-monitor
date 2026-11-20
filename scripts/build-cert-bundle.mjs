// Build a standard Unix ar archive from Node's bundled Mozilla CA roots.
// ESP8266 CertStore reads one DER certificate at a time from LittleFS.
import { rootCertificates } from 'node:tls';
import { X509Certificate, createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const out=fileURLToPath(new URL('../firmware/VenueMonitor/cert_bundle.h',import.meta.url));
const parts=[Buffer.from('!<arch>\n')];
rootCertificates.forEach((pem,i)=>{
  const der=new X509Certificate(pem).raw;
  const header=`${`${i}.der/`.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(der.length).padEnd(10)}\x60\n`;
  if(Buffer.byteLength(header)!==60)throw Error('Invalid ar header');
  parts.push(Buffer.from(header),der);
  if(der.length%2)parts.push(Buffer.from('\n'));
});
const archive=Buffer.concat(parts),version=createHash('sha256').update(archive).digest('hex');
let source=`// Generated from Node ${process.version} bundled Mozilla roots. Rebuild: node scripts/build-cert-bundle.mjs\n#pragma once\n#include <Arduino.h>\nconst char CERT_BUNDLE_VERSION[] = "${version}";\nconst uint8_t CERT_BUNDLE[] PROGMEM = {\n`;
for(let i=0;i<archive.length;i+=24)source+=Array.from(archive.subarray(i,i+24),b=>'0x'+b.toString(16).padStart(2,'0')).join(',')+',\n';
source+='};\n';
mkdirSync(fileURLToPath(new URL('../firmware/VenueMonitor',import.meta.url)),{recursive:true});
writeFileSync(out,source);
console.log(`Prepared ${rootCertificates.length} CA roots (${archive.length} bytes) for ESP8266 flash.`);
