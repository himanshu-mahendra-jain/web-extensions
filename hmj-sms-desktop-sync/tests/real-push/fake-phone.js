import crypto from "node:crypto";


/*
 * A phone running the HMJ SMS app, as far as the extension can tell: it
 * reads a v2 pairing code and sends Web Push messages to the browser's
 * push service, encrypted for the subscription (RFC 8291, aes128gcm)
 * and signed with the code's VAPID key (RFC 8292).
 */

const PAIRING_PREFIX = "sms_pair:v2";

const base64Url = (bytes) => Buffer.from(bytes).toString("base64url");

const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();


// The parts of a pairing code: where to send, the subscription's keys and the VAPID key pair.
export function readPairingCode(code) {
  const [prefix, endpoint, p256dh, auth, publicKey, privateKey, browserName] = code.split("|");

  if (prefix !== PAIRING_PREFIX || !endpoint || !privateKey) {
    throw new Error(`Not a v2 pairing code: ${code.slice(0, 40)}`);
  }

  return { endpoint, p256dh, auth, publicKey, privateKey, browserName };
}


// The payload encrypted for the subscription's p256dh and auth keys, with a header as RFC 8188 lays out.
function encrypt(pairing, text) {
  const receiverKey = Buffer.from(pairing.p256dh, "base64url");
  const authSecret = Buffer.from(pairing.auth, "base64url");

  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const senderKey = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(receiverKey);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), receiverKey, senderKey, Buffer.from([1])]);
  const inputKey = hmac(hmac(authSecret, shared), keyInfo);

  const salt = crypto.randomBytes(16);
  const pseudoRandomKey = hmac(salt, inputKey);
  const contentKey = hmac(pseudoRandomKey, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(pseudoRandomKey, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);

  const cipher = crypto.createCipheriv("aes-128-gcm", contentKey, nonce);
  // The last record ends with the delimiter 2.
  const body = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag()
  ]);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096);

  return Buffer.concat([salt, recordSize, Buffer.from([senderKey.length]), senderKey, body]);
}


// The Authorization header: a JWT for the push service's origin, signed with the VAPID private key.
function vapidAuthorization(pairing) {
  const publicKey = Buffer.from(pairing.publicKey, "base64url");
  const privateKey = crypto.createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: base64Url(publicKey.subarray(1, 33)),
      y: base64Url(publicKey.subarray(33, 65)),
      d: pairing.privateKey
    }
  });

  const header = base64Url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = base64Url(JSON.stringify({
    aud: new URL(pairing.endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 60 * 60,
    sub: "mailto:real-push-test@example.invalid"
  }));
  const unsigned = `${header}.${claims}`;
  const signature = crypto.sign("sha256", Buffer.from(unsigned), { key: privateKey, dsaEncoding: "ieee-p1363" });

  return `vapid t=${unsigned}.${base64Url(signature)}, k=${pairing.publicKey}`;
}


export class FakePhone {
  constructor({ id = "real-push-phone", name = "Test Phone" } = {}) {
    this.id = id;
    this.name = name;
    this.pairing = null;
  }


  // Reads the pairing code, then confirms the link with a test ping, as the app does after a scan.
  async pair(code) {
    this.pairing = readPairingCode(code);
    await this.send({ type: "TEST_PING", deviceId: this.id, deviceName: this.name });
  }


  // Sends a text message, such as { id, sender, body, otp }, as the app forwards one.
  sendSms(message) {
    return this.send({
      deviceId: this.id,
      deviceName: this.name,
      simSlot: 0,
      timestamp: Date.now(),
      ...message
    });
  }


  /*
   * Posts one push message and resolves with the push service's status, 201 when it took
   * the message. A 404 or 410 says the subscription is gone.
   */
  async send(data) {
    if (!this.pairing) throw new Error("The phone is not paired.");

    const response = await fetch(this.pairing.endpoint, {
      method: "POST",
      body: encrypt(this.pairing, JSON.stringify(data)),
      headers: {
        // Long enough for a browser that just started to connect to its push service.
        TTL: "600",
        Urgency: "high",
        "Content-Encoding": "aes128gcm",
        Authorization: vapidAuthorization(this.pairing)
      }
    });

    if (response.status !== 201) {
      throw new Error(`The push service answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }

    return response.status;
  }
}
