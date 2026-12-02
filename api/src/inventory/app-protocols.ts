/**
 * The application protocols anchor's observer names (`network.protocol.name`,
 * its `App`: `internal/inspect/plain.go` and `openings.go`), as their makers
 * write them. A row keeps the name in its evidence, so every row already
 * stored carries it. A name not listed here is shown as anchor wrote it.
 */
const NAMES: Record<string, string> = {
  cassandra: 'Cassandra',
  dhcp: 'DHCP',
  dhcpv6: 'DHCPv6',
  ftp: 'FTP',
  http: 'HTTP',
  http2: 'HTTP/2',
  imap: 'IMAP',
  memcached: 'memcached',
  modbus: 'Modbus/TCP',
  mongodb: 'MongoDB',
  mssql: 'SQL Server',
  mysql: 'MySQL',
  ntp: 'NTP',
  opcua: 'OPC UA',
  oracle: 'Oracle',
  pop3: 'POP3',
  postgres: 'PostgreSQL',
  rdp: 'RDP',
  redis: 'Redis',
  sip: 'SIP',
  smtp: 'SMTP',
  snmp: 'SNMP',
  snmpv3: 'SNMPv3',
  ssdp: 'SSDP',
  stun: 'STUN',
  syslog: 'syslog',
  telnet: 'Telnet',
  tftp: 'TFTP',
};

/** The evidence key anchor names the application protocol under. */
export const APP_PROTOCOL = 'network.protocol.name';

/** The application protocol a row's evidence names, or null. */
export function appProtocolOf(
  evidence: Record<string, unknown> | undefined,
): string | null {
  const name = evidence?.[APP_PROTOCOL];
  return typeof name === 'string' && name !== '' ? name : null;
}

/**
 * The applications with an encryption of their own, which the observer does
 * not read: anchor names one from its opening and says no protocol and an
 * unknown key exchange (`plain.go`, `openings.go`). SQL Server and Oracle
 * encrypt inside their own packets; the rest may: PostgreSQL after a GSSAPI
 * request (or a TLS one that went nowhere, which its opening cannot tell
 * apart), OPC UA under a security policy, RDP under its own security, SNMPv3
 * under its user model. MySQL is not one: after an SSLRequest it goes on to
 * TLS, so one with no protocol is TLS not seen.
 */
export const OWN_ENCRYPTION: Record<string, 'does' | 'may'> = {
  mssql: 'does',
  oracle: 'does',
  opcua: 'may',
  postgres: 'may',
  rdp: 'may',
  snmpv3: 'may',
};

/** "SQL Server" for `mssql`; a name not listed, as anchor wrote it. */
export const appProtocolName = (name: string): string => NAMES[name] ?? name;
