#!/usr/bin/env python3
"""
Outils APK sans SDK Android (Python 3 + « cryptography ») :

  apk_tools.py assemble <base.apk de aapt2> <sortie.apk> <dossier-racine-supplémentaire>
      Recrée le zip : contenu de aapt2 + tous les fichiers du dossier (classes.dex,
      lib/…, assets/…), avec resources.arsc non compressé et aligné sur 4 octets
      (exigé par Android 11+) et les fichiers non compressés alignés.

  apk_tools.py sign <entrée.apk> <sortie.apk> <keystore.p12/.jks PKCS12> <mot de passe>
      Signe avec le schéma de signature APK v2 (RSA PKCS#1 v1.5 + SHA-256).

  apk_tools.py verify <apk>
      Vérifie la signature v2 (empreintes + signature + certificat).
"""
import hashlib
import struct
import sys
import zipfile
import zlib
from pathlib import Path

V2_BLOCK_ID = 0x7109871A
SIG_RSA_PKCS1_SHA256 = 0x0103
MAGIC = b"APK Sig Block 42"
CHUNK = 1024 * 1024

# ------------------------------------------------------------------------- zip

STORE_EXT = {'.arsc', '.png', '.jpg', '.webp'}  # déjà compressés ou exigés non compressés


def _dos_time():
    # date fixe : construction reproductible
    return (0 << 11) | (0 << 5), ((2026 - 1980) << 9) | (1 << 5) | 1


def write_zip(entries, out_path):
    """entries : liste de (nom, données, compresser:bool). Alignement : 4 (ou 16 Ko pour .so) des entrées stockées."""
    dtime, ddate = _dos_time()
    buf = bytearray()
    central = bytearray()
    for name, data, compress in entries:
        nameb = name.encode('utf-8')
        crc = zlib.crc32(data) & 0xFFFFFFFF
        if compress:
            co = zlib.compressobj(9, zlib.DEFLATED, -15)
            payload = co.compress(data) + co.flush()
            method = 8
        else:
            payload = data
            method = 0
        offset = len(buf)
        extra = b''
        if method == 0:
            align = 16384 if name.endswith('.so') else 4
            data_start = offset + 30 + len(nameb)
            pad = (-data_start) % align
            extra = b'\x00' * pad
        flags = 0x0800  # noms en UTF-8
        buf += struct.pack('<IHHHHHIIIHH', 0x04034B50, 20, flags, method, dtime, ddate,
                           crc, len(payload), len(data), len(nameb), len(extra))
        buf += nameb + extra + payload
        central += struct.pack('<IHHHHHHIIIHHHHHII', 0x02014B50, 20, 20, flags, method, dtime, ddate,
                               crc, len(payload), len(data), len(nameb), 0, 0, 0, 0, 0, offset)
        central += nameb
    cd_offset = len(buf)
    eocd = struct.pack('<IHHHHIIH', 0x06054B50, 0, 0, len(entries), len(entries),
                       len(central), cd_offset, 0)
    Path(out_path).write_bytes(bytes(buf + central + eocd))


def assemble(base_apk, out_apk, extra_root):
    entries = []
    seen = set()
    with zipfile.ZipFile(base_apk) as z:
        for info in z.infolist():
            data = z.read(info)
            ext = Path(info.filename).suffix.lower()
            entries.append((info.filename, data, ext not in STORE_EXT))
            seen.add(info.filename)
    root = Path(extra_root)
    files = sorted(p for p in root.rglob('*') if p.is_file())
    # le manifeste doit rester en tête ; classes.dex juste après est l'usage courant
    files.sort(key=lambda p: (p.name != 'classes.dex', str(p)))
    for p in files:
        rel = p.relative_to(root).as_posix()
        if rel in seen:
            continue
        ext = p.suffix.lower()
        entries.append((rel, p.read_bytes(), ext not in STORE_EXT))
    # AndroidManifest.xml en premier
    entries.sort(key=lambda e: 0 if e[0] == 'AndroidManifest.xml' else 1)
    write_zip(entries, out_apk)
    print(f'{len(entries)} fichiers -> {out_apk}')

# --------------------------------------------------------------- signature v2


def _lp(b):
    return struct.pack('<I', len(b)) + b


def _find_eocd(data):
    pos = data.rfind(b'PK\x05\x06')
    if pos < 0:
        raise ValueError('fin de zip (EOCD) introuvable')
    cd_size, cd_off = struct.unpack('<II', data[pos + 12:pos + 20])
    return pos, cd_off, cd_size


def _chunk_digest(sections):
    digests = []
    for sec in sections:
        for i in range(0, len(sec), CHUNK):
            c = sec[i:i + CHUNK]
            digests.append(hashlib.sha256(b'\xa5' + struct.pack('<I', len(c)) + c).digest())
    return hashlib.sha256(b'\x5a' + struct.pack('<I', len(digests)) + b''.join(digests)).digest()


def _load_keystore(path, password):
    from cryptography.hazmat.primitives.serialization import pkcs12
    key, cert, _ = pkcs12.load_key_and_certificates(Path(path).read_bytes(), password.encode())
    if key is None or cert is None:
        raise ValueError('clé ou certificat absent du keystore')
    return key, cert


def sign(in_apk, out_apk, keystore, password):
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    data = Path(in_apk).read_bytes()
    eocd_pos, cd_off, cd_size = _find_eocd(data)
    if data[cd_off - 16:cd_off] == MAGIC:
        raise ValueError('APK déjà signé (bloc de signature présent)')
    entries = data[:cd_off]
    cd = data[cd_off:cd_off + cd_size]
    eocd = data[eocd_pos:]

    key, cert = _load_keystore(keystore, password)
    cert_der = cert.public_bytes(serialization.Encoding.DER)
    pub_der = key.public_key().public_bytes(serialization.Encoding.DER,
                                            serialization.PublicFormat.SubjectPublicKeyInfo)
    digest = _chunk_digest([entries, cd, eocd])  # l'EOCD contient encore l'offset d'origine du CD

    signed_data = (_lp(_lp(struct.pack('<I', SIG_RSA_PKCS1_SHA256) + _lp(digest)))
                   + _lp(_lp(cert_der))
                   + _lp(b''))
    signature = key.sign(signed_data, padding.PKCS1v15(), hashes.SHA256())
    signer = _lp(signed_data) + _lp(_lp(struct.pack('<I', SIG_RSA_PKCS1_SHA256) + _lp(signature))) + _lp(pub_der)
    v2_value = _lp(_lp(signer))

    pair = struct.pack('<Q', 4 + len(v2_value)) + struct.pack('<I', V2_BLOCK_ID) + v2_value
    size = len(pair) + 8 + 16
    block = struct.pack('<Q', size) + pair + struct.pack('<Q', size) + MAGIC

    new_eocd = eocd[:16] + struct.pack('<I', cd_off + len(block)) + eocd[20:]
    Path(out_apk).write_bytes(entries + block + cd + new_eocd)
    print(f'signé (v2) -> {out_apk}')


def verify(apk):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    data = Path(apk).read_bytes()
    eocd_pos, cd_off, cd_size = _find_eocd(data)
    if data[cd_off - 16:cd_off] != MAGIC:
        raise ValueError('pas de bloc de signature APK')
    size_footer = struct.unpack('<Q', data[cd_off - 24:cd_off - 16])[0]
    block_start = cd_off - size_footer - 8
    size_header = struct.unpack('<Q', data[block_start:block_start + 8])[0]
    if size_header != size_footer:
        raise ValueError('tailles du bloc incohérentes')
    pairs = data[block_start + 8:cd_off - 24]
    v2 = None
    i = 0
    while i < len(pairs):
        ln = struct.unpack('<Q', pairs[i:i + 8])[0]
        pid = struct.unpack('<I', pairs[i + 8:i + 12])[0]
        if pid == V2_BLOCK_ID:
            v2 = pairs[i + 12:i + 8 + ln]
        i += 8 + ln
    if v2 is None:
        raise ValueError('pas de signature v2')

    def rd(b, o):
        n = struct.unpack('<I', b[o:o + 4])[0]
        return b[o + 4:o + 4 + n], o + 4 + n

    signers, _ = rd(v2, 0)
    signer, _ = rd(signers, 0)
    sdata, o = rd(signer, 0)
    sigs, o = rd(signer, o)
    pub, o = rd(signer, o)
    digests, so = rd(sdata, 0)
    certs, so = rd(sdata, so)
    d0, _ = rd(digests, 0)
    alg = struct.unpack('<I', d0[:4])[0]
    dig, _ = rd(d0, 4)
    s0, _ = rd(sigs, 0)
    salg = struct.unpack('<I', s0[:4])[0]
    sig, _ = rd(s0, 4)
    c0, _ = rd(certs, 0)
    if alg != SIG_RSA_PKCS1_SHA256 or salg != alg:
        raise ValueError('algorithme inattendu')
    pubkey = serialization.load_der_public_key(pub)
    pubkey.verify(sig, sdata, padding.PKCS1v15(), hashes.SHA256())
    cert = x509.load_der_x509_certificate(c0)
    if cert.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo) != pub:
        raise ValueError('le certificat ne correspond pas à la clé')
    eocd = bytearray(data[eocd_pos:])
    eocd[16:20] = struct.pack('<I', block_start)
    recomputed = _chunk_digest([data[:block_start], data[cd_off:cd_off + cd_size], bytes(eocd)])
    if recomputed != dig:
        raise ValueError('empreinte du contenu invalide (APK modifié ?)')
    print('signature v2 valide :', cert.subject.rfc4514_string(),
          '| SHA-256 du certificat :', hashlib.sha256(c0).hexdigest())


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'assemble' and len(sys.argv) == 5:
        assemble(*sys.argv[2:5])
    elif cmd == 'sign' and len(sys.argv) == 6:
        sign(*sys.argv[2:6])
    elif cmd == 'verify' and len(sys.argv) == 3:
        verify(sys.argv[2])
    else:
        print(__doc__)
        sys.exit(2)
