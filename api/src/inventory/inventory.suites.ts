/**
 * TLS 1.2 cipher suites that settle a flow's risk on their own, by IANA
 * codepoint.
 *
 * anchor names a suite as Go's crypto/tls does, and Go has names only for the
 * suites it implements: every other one, TLS_RSA_WITH_AES_256_CBC_SHA256 and
 * each static (EC)DH, PSK, anonymous and NULL suite among them, arrives as
 * `0x003D`. Read by name alone, those were rated "classical" (High) when what
 * they agree is no key at all, or none that outlives the server's. So a suite
 * known only by number is looked up here.
 *
 * - `rsa`: RSA key transport.
 * - `static`: no ephemeral key: static (EC)DH, PSK alone or with RSA, Kerberos.
 * - `anon`: ephemeral, but unauthenticated, so anybody in the path agrees it.
 * - `clear`: NULL encryption: the traffic is not encrypted at all.
 *
 * Every suite with an ephemeral, authenticated key exchange (DHE, ECDHE, their
 * PSK forms, SRP, ECCPWD) is left out: those are classical and High, as is a
 * suite this table does not name.
 *
 * Generated from IANA's TLS Cipher Suites registry, tls-parameters-4.csv
 * (https://www.iana.org/assignments/tls-parameters/), fetched 2026-11-02,
 * sha256 ab795a0c20415dad3b9b9e1566a71c941bb7593d5ff72c2bdcc91356548e0fa5.
 * Regenerate rather than edit: the families are read off each suite's name.
 */
export type SuiteClass = 'rsa' | 'static' | 'anon' | 'clear';

export const SUITES: ReadonlyMap<number, SuiteClass> = new Map<
  number,
  SuiteClass
>([
  [0x0003, 'rsa'], // TLS_RSA_EXPORT_WITH_RC4_40_MD5
  [0x0004, 'rsa'], // TLS_RSA_WITH_RC4_128_MD5
  [0x0005, 'rsa'], // TLS_RSA_WITH_RC4_128_SHA
  [0x0006, 'rsa'], // TLS_RSA_EXPORT_WITH_RC2_CBC_40_MD5
  [0x0007, 'rsa'], // TLS_RSA_WITH_IDEA_CBC_SHA
  [0x0008, 'rsa'], // TLS_RSA_EXPORT_WITH_DES40_CBC_SHA
  [0x0009, 'rsa'], // TLS_RSA_WITH_DES_CBC_SHA
  [0x000a, 'rsa'], // TLS_RSA_WITH_3DES_EDE_CBC_SHA
  [0x002f, 'rsa'], // TLS_RSA_WITH_AES_128_CBC_SHA
  [0x0035, 'rsa'], // TLS_RSA_WITH_AES_256_CBC_SHA
  [0x003c, 'rsa'], // TLS_RSA_WITH_AES_128_CBC_SHA256
  [0x003d, 'rsa'], // TLS_RSA_WITH_AES_256_CBC_SHA256
  [0x0041, 'rsa'], // TLS_RSA_WITH_CAMELLIA_128_CBC_SHA
  [0x0084, 'rsa'], // TLS_RSA_WITH_CAMELLIA_256_CBC_SHA
  [0x0096, 'rsa'], // TLS_RSA_WITH_SEED_CBC_SHA
  [0x009c, 'rsa'], // TLS_RSA_WITH_AES_128_GCM_SHA256
  [0x009d, 'rsa'], // TLS_RSA_WITH_AES_256_GCM_SHA384
  [0x00ba, 'rsa'], // TLS_RSA_WITH_CAMELLIA_128_CBC_SHA256
  [0x00c0, 'rsa'], // TLS_RSA_WITH_CAMELLIA_256_CBC_SHA256
  [0xc03c, 'rsa'], // TLS_RSA_WITH_ARIA_128_CBC_SHA256
  [0xc03d, 'rsa'], // TLS_RSA_WITH_ARIA_256_CBC_SHA384
  [0xc050, 'rsa'], // TLS_RSA_WITH_ARIA_128_GCM_SHA256
  [0xc051, 'rsa'], // TLS_RSA_WITH_ARIA_256_GCM_SHA384
  [0xc07a, 'rsa'], // TLS_RSA_WITH_CAMELLIA_128_GCM_SHA256
  [0xc07b, 'rsa'], // TLS_RSA_WITH_CAMELLIA_256_GCM_SHA384
  [0xc09c, 'rsa'], // TLS_RSA_WITH_AES_128_CCM
  [0xc09d, 'rsa'], // TLS_RSA_WITH_AES_256_CCM
  [0xc0a0, 'rsa'], // TLS_RSA_WITH_AES_128_CCM_8
  [0xc0a1, 'rsa'], // TLS_RSA_WITH_AES_256_CCM_8
  [0x000b, 'static'], // TLS_DH_DSS_EXPORT_WITH_DES40_CBC_SHA
  [0x000c, 'static'], // TLS_DH_DSS_WITH_DES_CBC_SHA
  [0x000d, 'static'], // TLS_DH_DSS_WITH_3DES_EDE_CBC_SHA
  [0x000e, 'static'], // TLS_DH_RSA_EXPORT_WITH_DES40_CBC_SHA
  [0x000f, 'static'], // TLS_DH_RSA_WITH_DES_CBC_SHA
  [0x0010, 'static'], // TLS_DH_RSA_WITH_3DES_EDE_CBC_SHA
  [0x001e, 'static'], // TLS_KRB5_WITH_DES_CBC_SHA
  [0x001f, 'static'], // TLS_KRB5_WITH_3DES_EDE_CBC_SHA
  [0x0020, 'static'], // TLS_KRB5_WITH_RC4_128_SHA
  [0x0021, 'static'], // TLS_KRB5_WITH_IDEA_CBC_SHA
  [0x0022, 'static'], // TLS_KRB5_WITH_DES_CBC_MD5
  [0x0023, 'static'], // TLS_KRB5_WITH_3DES_EDE_CBC_MD5
  [0x0024, 'static'], // TLS_KRB5_WITH_RC4_128_MD5
  [0x0025, 'static'], // TLS_KRB5_WITH_IDEA_CBC_MD5
  [0x0026, 'static'], // TLS_KRB5_EXPORT_WITH_DES_CBC_40_SHA
  [0x0027, 'static'], // TLS_KRB5_EXPORT_WITH_RC2_CBC_40_SHA
  [0x0028, 'static'], // TLS_KRB5_EXPORT_WITH_RC4_40_SHA
  [0x0029, 'static'], // TLS_KRB5_EXPORT_WITH_DES_CBC_40_MD5
  [0x002a, 'static'], // TLS_KRB5_EXPORT_WITH_RC2_CBC_40_MD5
  [0x002b, 'static'], // TLS_KRB5_EXPORT_WITH_RC4_40_MD5
  [0x0030, 'static'], // TLS_DH_DSS_WITH_AES_128_CBC_SHA
  [0x0031, 'static'], // TLS_DH_RSA_WITH_AES_128_CBC_SHA
  [0x0036, 'static'], // TLS_DH_DSS_WITH_AES_256_CBC_SHA
  [0x0037, 'static'], // TLS_DH_RSA_WITH_AES_256_CBC_SHA
  [0x003e, 'static'], // TLS_DH_DSS_WITH_AES_128_CBC_SHA256
  [0x003f, 'static'], // TLS_DH_RSA_WITH_AES_128_CBC_SHA256
  [0x0042, 'static'], // TLS_DH_DSS_WITH_CAMELLIA_128_CBC_SHA
  [0x0043, 'static'], // TLS_DH_RSA_WITH_CAMELLIA_128_CBC_SHA
  [0x0068, 'static'], // TLS_DH_DSS_WITH_AES_256_CBC_SHA256
  [0x0069, 'static'], // TLS_DH_RSA_WITH_AES_256_CBC_SHA256
  [0x0085, 'static'], // TLS_DH_DSS_WITH_CAMELLIA_256_CBC_SHA
  [0x0086, 'static'], // TLS_DH_RSA_WITH_CAMELLIA_256_CBC_SHA
  [0x008a, 'static'], // TLS_PSK_WITH_RC4_128_SHA
  [0x008b, 'static'], // TLS_PSK_WITH_3DES_EDE_CBC_SHA
  [0x008c, 'static'], // TLS_PSK_WITH_AES_128_CBC_SHA
  [0x008d, 'static'], // TLS_PSK_WITH_AES_256_CBC_SHA
  [0x0092, 'static'], // TLS_RSA_PSK_WITH_RC4_128_SHA
  [0x0093, 'static'], // TLS_RSA_PSK_WITH_3DES_EDE_CBC_SHA
  [0x0094, 'static'], // TLS_RSA_PSK_WITH_AES_128_CBC_SHA
  [0x0095, 'static'], // TLS_RSA_PSK_WITH_AES_256_CBC_SHA
  [0x0097, 'static'], // TLS_DH_DSS_WITH_SEED_CBC_SHA
  [0x0098, 'static'], // TLS_DH_RSA_WITH_SEED_CBC_SHA
  [0x00a0, 'static'], // TLS_DH_RSA_WITH_AES_128_GCM_SHA256
  [0x00a1, 'static'], // TLS_DH_RSA_WITH_AES_256_GCM_SHA384
  [0x00a4, 'static'], // TLS_DH_DSS_WITH_AES_128_GCM_SHA256
  [0x00a5, 'static'], // TLS_DH_DSS_WITH_AES_256_GCM_SHA384
  [0x00a8, 'static'], // TLS_PSK_WITH_AES_128_GCM_SHA256
  [0x00a9, 'static'], // TLS_PSK_WITH_AES_256_GCM_SHA384
  [0x00ac, 'static'], // TLS_RSA_PSK_WITH_AES_128_GCM_SHA256
  [0x00ad, 'static'], // TLS_RSA_PSK_WITH_AES_256_GCM_SHA384
  [0x00ae, 'static'], // TLS_PSK_WITH_AES_128_CBC_SHA256
  [0x00af, 'static'], // TLS_PSK_WITH_AES_256_CBC_SHA384
  [0x00b6, 'static'], // TLS_RSA_PSK_WITH_AES_128_CBC_SHA256
  [0x00b7, 'static'], // TLS_RSA_PSK_WITH_AES_256_CBC_SHA384
  [0x00bb, 'static'], // TLS_DH_DSS_WITH_CAMELLIA_128_CBC_SHA256
  [0x00bc, 'static'], // TLS_DH_RSA_WITH_CAMELLIA_128_CBC_SHA256
  [0x00c1, 'static'], // TLS_DH_DSS_WITH_CAMELLIA_256_CBC_SHA256
  [0x00c2, 'static'], // TLS_DH_RSA_WITH_CAMELLIA_256_CBC_SHA256
  [0xc002, 'static'], // TLS_ECDH_ECDSA_WITH_RC4_128_SHA
  [0xc003, 'static'], // TLS_ECDH_ECDSA_WITH_3DES_EDE_CBC_SHA
  [0xc004, 'static'], // TLS_ECDH_ECDSA_WITH_AES_128_CBC_SHA
  [0xc005, 'static'], // TLS_ECDH_ECDSA_WITH_AES_256_CBC_SHA
  [0xc00c, 'static'], // TLS_ECDH_RSA_WITH_RC4_128_SHA
  [0xc00d, 'static'], // TLS_ECDH_RSA_WITH_3DES_EDE_CBC_SHA
  [0xc00e, 'static'], // TLS_ECDH_RSA_WITH_AES_128_CBC_SHA
  [0xc00f, 'static'], // TLS_ECDH_RSA_WITH_AES_256_CBC_SHA
  [0xc025, 'static'], // TLS_ECDH_ECDSA_WITH_AES_128_CBC_SHA256
  [0xc026, 'static'], // TLS_ECDH_ECDSA_WITH_AES_256_CBC_SHA384
  [0xc029, 'static'], // TLS_ECDH_RSA_WITH_AES_128_CBC_SHA256
  [0xc02a, 'static'], // TLS_ECDH_RSA_WITH_AES_256_CBC_SHA384
  [0xc02d, 'static'], // TLS_ECDH_ECDSA_WITH_AES_128_GCM_SHA256
  [0xc02e, 'static'], // TLS_ECDH_ECDSA_WITH_AES_256_GCM_SHA384
  [0xc031, 'static'], // TLS_ECDH_RSA_WITH_AES_128_GCM_SHA256
  [0xc032, 'static'], // TLS_ECDH_RSA_WITH_AES_256_GCM_SHA384
  [0xc03e, 'static'], // TLS_DH_DSS_WITH_ARIA_128_CBC_SHA256
  [0xc03f, 'static'], // TLS_DH_DSS_WITH_ARIA_256_CBC_SHA384
  [0xc040, 'static'], // TLS_DH_RSA_WITH_ARIA_128_CBC_SHA256
  [0xc041, 'static'], // TLS_DH_RSA_WITH_ARIA_256_CBC_SHA384
  [0xc04a, 'static'], // TLS_ECDH_ECDSA_WITH_ARIA_128_CBC_SHA256
  [0xc04b, 'static'], // TLS_ECDH_ECDSA_WITH_ARIA_256_CBC_SHA384
  [0xc04e, 'static'], // TLS_ECDH_RSA_WITH_ARIA_128_CBC_SHA256
  [0xc04f, 'static'], // TLS_ECDH_RSA_WITH_ARIA_256_CBC_SHA384
  [0xc054, 'static'], // TLS_DH_RSA_WITH_ARIA_128_GCM_SHA256
  [0xc055, 'static'], // TLS_DH_RSA_WITH_ARIA_256_GCM_SHA384
  [0xc058, 'static'], // TLS_DH_DSS_WITH_ARIA_128_GCM_SHA256
  [0xc059, 'static'], // TLS_DH_DSS_WITH_ARIA_256_GCM_SHA384
  [0xc05e, 'static'], // TLS_ECDH_ECDSA_WITH_ARIA_128_GCM_SHA256
  [0xc05f, 'static'], // TLS_ECDH_ECDSA_WITH_ARIA_256_GCM_SHA384
  [0xc062, 'static'], // TLS_ECDH_RSA_WITH_ARIA_128_GCM_SHA256
  [0xc063, 'static'], // TLS_ECDH_RSA_WITH_ARIA_256_GCM_SHA384
  [0xc064, 'static'], // TLS_PSK_WITH_ARIA_128_CBC_SHA256
  [0xc065, 'static'], // TLS_PSK_WITH_ARIA_256_CBC_SHA384
  [0xc068, 'static'], // TLS_RSA_PSK_WITH_ARIA_128_CBC_SHA256
  [0xc069, 'static'], // TLS_RSA_PSK_WITH_ARIA_256_CBC_SHA384
  [0xc06a, 'static'], // TLS_PSK_WITH_ARIA_128_GCM_SHA256
  [0xc06b, 'static'], // TLS_PSK_WITH_ARIA_256_GCM_SHA384
  [0xc06e, 'static'], // TLS_RSA_PSK_WITH_ARIA_128_GCM_SHA256
  [0xc06f, 'static'], // TLS_RSA_PSK_WITH_ARIA_256_GCM_SHA384
  [0xc074, 'static'], // TLS_ECDH_ECDSA_WITH_CAMELLIA_128_CBC_SHA256
  [0xc075, 'static'], // TLS_ECDH_ECDSA_WITH_CAMELLIA_256_CBC_SHA384
  [0xc078, 'static'], // TLS_ECDH_RSA_WITH_CAMELLIA_128_CBC_SHA256
  [0xc079, 'static'], // TLS_ECDH_RSA_WITH_CAMELLIA_256_CBC_SHA384
  [0xc07e, 'static'], // TLS_DH_RSA_WITH_CAMELLIA_128_GCM_SHA256
  [0xc07f, 'static'], // TLS_DH_RSA_WITH_CAMELLIA_256_GCM_SHA384
  [0xc082, 'static'], // TLS_DH_DSS_WITH_CAMELLIA_128_GCM_SHA256
  [0xc083, 'static'], // TLS_DH_DSS_WITH_CAMELLIA_256_GCM_SHA384
  [0xc088, 'static'], // TLS_ECDH_ECDSA_WITH_CAMELLIA_128_GCM_SHA256
  [0xc089, 'static'], // TLS_ECDH_ECDSA_WITH_CAMELLIA_256_GCM_SHA384
  [0xc08c, 'static'], // TLS_ECDH_RSA_WITH_CAMELLIA_128_GCM_SHA256
  [0xc08d, 'static'], // TLS_ECDH_RSA_WITH_CAMELLIA_256_GCM_SHA384
  [0xc08e, 'static'], // TLS_PSK_WITH_CAMELLIA_128_GCM_SHA256
  [0xc08f, 'static'], // TLS_PSK_WITH_CAMELLIA_256_GCM_SHA384
  [0xc092, 'static'], // TLS_RSA_PSK_WITH_CAMELLIA_128_GCM_SHA256
  [0xc093, 'static'], // TLS_RSA_PSK_WITH_CAMELLIA_256_GCM_SHA384
  [0xc094, 'static'], // TLS_PSK_WITH_CAMELLIA_128_CBC_SHA256
  [0xc095, 'static'], // TLS_PSK_WITH_CAMELLIA_256_CBC_SHA384
  [0xc098, 'static'], // TLS_RSA_PSK_WITH_CAMELLIA_128_CBC_SHA256
  [0xc099, 'static'], // TLS_RSA_PSK_WITH_CAMELLIA_256_CBC_SHA384
  [0xc0a4, 'static'], // TLS_PSK_WITH_AES_128_CCM
  [0xc0a5, 'static'], // TLS_PSK_WITH_AES_256_CCM
  [0xc0a8, 'static'], // TLS_PSK_WITH_AES_128_CCM_8
  [0xc0a9, 'static'], // TLS_PSK_WITH_AES_256_CCM_8
  [0xccab, 'static'], // TLS_PSK_WITH_CHACHA20_POLY1305_SHA256
  [0xccae, 'static'], // TLS_RSA_PSK_WITH_CHACHA20_POLY1305_SHA256
  [0x0017, 'anon'], // TLS_DH_anon_EXPORT_WITH_RC4_40_MD5
  [0x0018, 'anon'], // TLS_DH_anon_WITH_RC4_128_MD5
  [0x0019, 'anon'], // TLS_DH_anon_EXPORT_WITH_DES40_CBC_SHA
  [0x001a, 'anon'], // TLS_DH_anon_WITH_DES_CBC_SHA
  [0x001b, 'anon'], // TLS_DH_anon_WITH_3DES_EDE_CBC_SHA
  [0x0034, 'anon'], // TLS_DH_anon_WITH_AES_128_CBC_SHA
  [0x003a, 'anon'], // TLS_DH_anon_WITH_AES_256_CBC_SHA
  [0x0046, 'anon'], // TLS_DH_anon_WITH_CAMELLIA_128_CBC_SHA
  [0x006c, 'anon'], // TLS_DH_anon_WITH_AES_128_CBC_SHA256
  [0x006d, 'anon'], // TLS_DH_anon_WITH_AES_256_CBC_SHA256
  [0x0089, 'anon'], // TLS_DH_anon_WITH_CAMELLIA_256_CBC_SHA
  [0x009b, 'anon'], // TLS_DH_anon_WITH_SEED_CBC_SHA
  [0x00a6, 'anon'], // TLS_DH_anon_WITH_AES_128_GCM_SHA256
  [0x00a7, 'anon'], // TLS_DH_anon_WITH_AES_256_GCM_SHA384
  [0x00bf, 'anon'], // TLS_DH_anon_WITH_CAMELLIA_128_CBC_SHA256
  [0x00c5, 'anon'], // TLS_DH_anon_WITH_CAMELLIA_256_CBC_SHA256
  [0xc016, 'anon'], // TLS_ECDH_anon_WITH_RC4_128_SHA
  [0xc017, 'anon'], // TLS_ECDH_anon_WITH_3DES_EDE_CBC_SHA
  [0xc018, 'anon'], // TLS_ECDH_anon_WITH_AES_128_CBC_SHA
  [0xc019, 'anon'], // TLS_ECDH_anon_WITH_AES_256_CBC_SHA
  [0xc046, 'anon'], // TLS_DH_anon_WITH_ARIA_128_CBC_SHA256
  [0xc047, 'anon'], // TLS_DH_anon_WITH_ARIA_256_CBC_SHA384
  [0xc05a, 'anon'], // TLS_DH_anon_WITH_ARIA_128_GCM_SHA256
  [0xc05b, 'anon'], // TLS_DH_anon_WITH_ARIA_256_GCM_SHA384
  [0xc084, 'anon'], // TLS_DH_anon_WITH_CAMELLIA_128_GCM_SHA256
  [0xc085, 'anon'], // TLS_DH_anon_WITH_CAMELLIA_256_GCM_SHA384
  [0x0000, 'clear'], // TLS_NULL_WITH_NULL_NULL
  [0x0001, 'clear'], // TLS_RSA_WITH_NULL_MD5
  [0x0002, 'clear'], // TLS_RSA_WITH_NULL_SHA
  [0x002c, 'clear'], // TLS_PSK_WITH_NULL_SHA
  [0x002d, 'clear'], // TLS_DHE_PSK_WITH_NULL_SHA
  [0x002e, 'clear'], // TLS_RSA_PSK_WITH_NULL_SHA
  [0x003b, 'clear'], // TLS_RSA_WITH_NULL_SHA256
  [0x00b0, 'clear'], // TLS_PSK_WITH_NULL_SHA256
  [0x00b1, 'clear'], // TLS_PSK_WITH_NULL_SHA384
  [0x00b4, 'clear'], // TLS_DHE_PSK_WITH_NULL_SHA256
  [0x00b5, 'clear'], // TLS_DHE_PSK_WITH_NULL_SHA384
  [0x00b8, 'clear'], // TLS_RSA_PSK_WITH_NULL_SHA256
  [0x00b9, 'clear'], // TLS_RSA_PSK_WITH_NULL_SHA384
  [0xc001, 'clear'], // TLS_ECDH_ECDSA_WITH_NULL_SHA
  [0xc006, 'clear'], // TLS_ECDHE_ECDSA_WITH_NULL_SHA
  [0xc00b, 'clear'], // TLS_ECDH_RSA_WITH_NULL_SHA
  [0xc010, 'clear'], // TLS_ECDHE_RSA_WITH_NULL_SHA
  [0xc015, 'clear'], // TLS_ECDH_anon_WITH_NULL_SHA
  [0xc039, 'clear'], // TLS_ECDHE_PSK_WITH_NULL_SHA
  [0xc03a, 'clear'], // TLS_ECDHE_PSK_WITH_NULL_SHA256
  [0xc03b, 'clear'], // TLS_ECDHE_PSK_WITH_NULL_SHA384
]);
