import "./__mocks__/single-use-surveys-setup";
import * as cuid2 from "@paralleldrive/cuid2";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as crypto from "@/lib/crypto";
import { env } from "@/lib/env";
import {
  generateSurveySingleUseLinkParams,
  generateSurveySingleUseLinkParamsList,
  generateSurveySingleUseSignature,
  validateSurveySingleUseLinkParams,
} from "./single-use-surveys";

describe("Single Use Surveys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("encrypted single-use links are bound to their survey (ENG-2758)", () => {
    // Two surveys that, on Formbricks Cloud, would belong to two different organisations: one
    // deployment, one ENCRYPTION_KEY, every tenant.
    const SURVEY_A = "cm0aaaaaaaaaaaaaaaaaaaaa1"; // the attacker's own survey
    const SURVEY_B = "cm0bbbbbbbbbbbbbbbbbbbbb2"; // the victim's survey
    const PLAIN_CUID = "cm8f4x9mm0001gx9h5b7d7h3q";

    // A reversible stand-in for AES. What binds a link to its survey is the HMAC, and `decrypt` is
    // injected here, so the cheapest level that can fail on this bug needs no cipher at all. The
    // round trip against real AES-256-GCM and a real deployment key is proven separately in
    // modules/survey/link/lib/single-use-link.test.ts.
    // Colon-joined, like the real `symmetricEncrypt` (`iv:ciphertext:tag`, and `iv:ciphertext` on the
    // legacy CBC layout). The separator is not decoration: a cuid2 cannot contain one, which is how
    // plaintext mode tells an ordinary single-use id from a ciphertext without trusting a decrypt
    // implementation to throw. A fake without it would exercise a shape production never produces.
    const fakeEncrypt = (plaintext: string) => `iv:enc(${plaintext}):tag`;
    const fakeDecrypt = (ciphertext: string) => {
      const match = /^iv:enc\((.*)\):tag$/.exec(ciphertext);
      if (!match) throw new Error("Invalid encrypted payload");
      return match[1];
    };

    beforeEach(() => {
      vi.mocked(env).ENCRYPTION_KEY = "test-encryption-key";
      vi.mocked(cuid2.createId).mockReturnValue(PLAIN_CUID);
      vi.mocked(cuid2.isCuid).mockImplementation((value: string) => value === PLAIN_CUID);
      vi.mocked(crypto.symmetricEncrypt).mockImplementation(fakeEncrypt);
    });

    const mintForA = () => generateSurveySingleUseLinkParams(SURVEY_A, true);

    const presentTo = (
      surveyId: string,
      params: { suId: string; suToken?: string },
      decrypt: (value: string) => string = fakeDecrypt
    ) =>
      validateSurveySingleUseLinkParams({
        surveyId,
        suId: params.suId,
        suToken: params.suToken,
        isEncrypted: true,
        decrypt,
      });

    test("mints a binding token, as plaintext mode already did", () => {
      expect(mintForA().suToken).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/));
    });

    test("every link in a bulk batch carries one", () => {
      // The contract the management endpoint's own comment already claimed.
      const batch = generateSurveySingleUseLinkParamsList(3, SURVEY_A, true);

      expect(batch).toHaveLength(3);
      expect(batch.every((params) => /^[0-9a-f]{64}$/.test(params.suToken))).toBe(true);
    });

    test("a link minted for survey A is rejected when presented to survey B", () => {
      const minted = mintForA();

      // Control: its own survey accepts it and yields the plaintext CUID.
      expect(presentTo(SURVEY_A, minted)).toEqual({ ok: true, singleUseId: PLAIN_CUID });

      // The bug: survey B used to accept this and hand back that same plaintext CUID -- the value
      // both response endpoints then require in the request body.
      expect(presentTo(SURVEY_B, minted)).toEqual({ ok: false, reason: "signature_mismatch" });
    });

    test("rejects an encrypted link with no binding token at all", () => {
      expect(presentTo(SURVEY_A, { suId: mintForA().suId })).toEqual({
        ok: false,
        reason: "missing_signature",
      });
    });

    test("rejects a token minted for another survey, and one minted for another ciphertext", () => {
      const minted = mintForA();

      expect(
        presentTo(SURVEY_A, {
          suId: minted.suId,
          suToken: generateSurveySingleUseSignature(SURVEY_B, minted.suId),
        })
      ).toEqual({ ok: false, reason: "signature_mismatch" });

      expect(
        presentTo(SURVEY_A, { suId: fakeEncrypt("cm0other0000000000000000x"), suToken: minted.suToken })
      ).toEqual({ ok: false, reason: "signature_mismatch" });
    });

    /**
     * Toggling encryption is a supported share-modal action, and the signature does not record which
     * mode a link was minted in. Without the plaintext-mode refusal the same physical link resolves to
     * the ciphertext in one mode and to the cuid inside it in the other — two single-use identities for
     * one link, so a response stored under the first is invisible to the lookup for the second and the
     * survey reopens. Raised in review on #9131.
     */
    describe("a link minted in encrypted mode, presented after encryption is turned off", () => {
      const openInPlaintextMode = (suId: string, suToken: string) =>
        validateSurveySingleUseLinkParams({
          surveyId: SURVEY_A,
          suId,
          suToken,
          isEncrypted: false,
          decrypt: fakeDecrypt,
        });

      test("is refused, rather than canonicalized to its own ciphertext", () => {
        const minted = mintForA();

        expect(openInPlaintextMode(minted.suId, minted.suToken)).toEqual({
          ok: false,
          reason: "encrypted_id_in_plaintext_mode",
        });
      });

      test("and the two modes can no longer disagree about its identity", () => {
        const minted = mintForA();

        const inEncryptedMode = presentTo(SURVEY_A, minted);
        expect(inEncryptedMode).toEqual({ ok: true, singleUseId: PLAIN_CUID });
        // The only other outcome the resolver can now reach for this link is a refusal, so there is no
        // second identity for a response to be stored under.
        expect(openInPlaintextMode(minted.suId, minted.suToken).ok).toBe(false);
      });

      test("a genuine plaintext link still opens in plaintext mode", () => {
        // The control. A refusal that also rejected ordinary plaintext links would be an outage, and
        // every assertion above would still pass.
        const plaintext = generateSurveySingleUseLinkParams(SURVEY_A, false);

        expect(openInPlaintextMode(plaintext.suId, plaintext.suToken)).toEqual({
          ok: true,
          singleUseId: PLAIN_CUID,
        });
      });

      test("and the mirror case — a plaintext link after encryption is turned on — is refused too", () => {
        // The other half of the same toggle, and the half that was already safe: a bare cuid has no
        // colons, so `symmetricDecrypt` refuses it outright rather than yielding a second identity.
        // Asserted so the asymmetry between the two directions is a decision on the record, not an
        // accident of the cipher's input format.
        const plaintext = generateSurveySingleUseLinkParams(SURVEY_A, false);

        expect(presentTo(SURVEY_A, plaintext)).toEqual({ ok: false, reason: "decryption_failed" });
      });

      test("a plaintext id is never handed to the cipher at all", () => {
        // The refusal must rest on the value's shape, not on the decrypt throwing. A caller-supplied
        // stub that returns a cuid for anything — which is exactly what the v1 gate's suite mocks —
        // would otherwise turn every ordinary plaintext link into a refusal.
        const plaintext = generateSurveySingleUseLinkParams(SURVEY_A, false);
        const permissiveDecrypt = vi.fn(() => PLAIN_CUID);

        expect(
          validateSurveySingleUseLinkParams({
            surveyId: SURVEY_A,
            suId: plaintext.suId,
            suToken: plaintext.suToken,
            isEncrypted: false,
            decrypt: permissiveDecrypt,
          })
        ).toEqual({ ok: true, singleUseId: PLAIN_CUID });
        expect(permissiveDecrypt).not.toHaveBeenCalled();
      });

      test("an operator's custom id that is not a ciphertext still opens", () => {
        // Custom ids are plaintext-only and operator-chosen, so they must survive the decrypt probe.
        const custom = generateSurveySingleUseLinkParams(SURVEY_A, false, "ORDER-12345");

        expect(openInPlaintextMode(custom.suId, custom.suToken)).toEqual({
          ok: true,
          singleUseId: "ORDER-12345",
        });
      });
    });

    test("never decrypts a suId whose token it has not accepted", () => {
      // The ordering is the behaviour, not an implementation detail. `symmetricDecrypt` routes a
      // two-part payload to unauthenticated AES-256-CBC, and running any cipher over attacker-chosen
      // input is what made the victim's link page a decryption oracle.
      const decrypt = vi.fn(fakeDecrypt);

      expect(presentTo(SURVEY_B, mintForA(), decrypt)).toEqual({
        ok: false,
        reason: "signature_mismatch",
      });
      expect(decrypt).not.toHaveBeenCalled();
    });
  });

  describe("SINGLE_USE_LEGACY_UNSIGNED_UNTIL grace window", () => {
    const SURVEY_A = "cm0aaaaaaaaaaaaaaaaaaaaa1";
    const SURVEY_B = "cm0bbbbbbbbbbbbbbbbbbbbb2";
    const PLAIN_CUID = "cm8f4x9mm0001gx9h5b7d7h3q";

    const fakeEncrypt = (plaintext: string) => `iv:enc(${plaintext}):tag`;
    const fakeDecrypt = (ciphertext: string) => {
      const match = /^iv:enc\((.*)\):tag$/.exec(ciphertext);
      if (!match) throw new Error("Invalid encrypted payload");
      return match[1];
    };

    // Far enough either side of today that these never go stale, so no clock faking is needed.
    const OPEN = "2099-01-01";
    const CLOSED = "2000-01-01";

    beforeEach(() => {
      vi.mocked(env).ENCRYPTION_KEY = "test-encryption-key";
      vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = undefined;
      vi.mocked(cuid2.createId).mockReturnValue(PLAIN_CUID);
      vi.mocked(cuid2.isCuid).mockImplementation((value: string) => value === PLAIN_CUID);
      vi.mocked(crypto.symmetricEncrypt).mockImplementation(fakeEncrypt);
    });

    afterEach(() => {
      vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = undefined;
    });

    // A pre-ENG-2758 link: an encrypted suId and nothing else. Minting one is the only thing this
    // codebase can no longer do, so it is built from the ciphertext directly.
    const legacyLink = () => ({ suId: fakeEncrypt(PLAIN_CUID) });

    const present = (
      surveyId: string,
      params: { suId: string; suToken?: string },
      isEncrypted = true,
      decrypt: (value: string) => string = fakeDecrypt
    ) => validateSurveySingleUseLinkParams({ surveyId, ...params, isEncrypted, decrypt });

    test("rejects an unsigned legacy link when unset, which is the default", () => {
      expect(present(SURVEY_A, legacyLink())).toEqual({ ok: false, reason: "missing_signature" });
    });

    test("admits one while the window is open, and says so on the result", () => {
      vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = OPEN;

      expect(present(SURVEY_A, legacyLink())).toEqual({
        ok: true,
        singleUseId: PLAIN_CUID,
        legacyUnsigned: true,
      });
    });

    test("rejects it again once the date has passed", () => {
      vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = CLOSED;

      expect(present(SURVEY_A, legacyLink())).toEqual({ ok: false, reason: "missing_signature" });
    });

    test("does not mark an ordinary signed link, even with the window open", () => {
      vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = OPEN;
      const minted = generateSurveySingleUseLinkParams(SURVEY_A, true);

      // No `legacyUnsigned`, so the metric and the log stay quiet for traffic that never needed the
      // window — otherwise its usage could never be read as "safe to close".
      expect(present(SURVEY_A, minted)).toEqual({ ok: true, singleUseId: PLAIN_CUID });
    });

    describe("stays narrow on each of its three axes", () => {
      test("plaintext mode is never graced — it has required a token since 5.0", () => {
        vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = OPEN;

        expect(present(SURVEY_A, { suId: PLAIN_CUID }, false)).toEqual({
          ok: false,
          reason: "missing_signature",
        });
      });

      test("a token that is present and wrong is never graced", () => {
        vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = OPEN;
        const minted = generateSurveySingleUseLinkParams(SURVEY_B, true);

        // Survey B's token replayed onto survey A. Only an *absent* token has the shape of a legacy
        // link; a wrong one is a forgery or a rotated key, and the window must not launder it.
        expect(present(SURVEY_A, { suId: minted.suId, suToken: minted.suToken })).toEqual({
          ok: false,
          reason: "signature_mismatch",
        });
      });

      test("the suId must still decrypt to a cuid under this deployment's key", () => {
        vi.mocked(env).SINGLE_USE_LEGACY_UNSIGNED_UNTIL = OPEN;

        // The window drops the signature requirement, not the cipher. An arbitrary string is still
        // refused, so the residual exposure is bounded to ciphertexts this key actually produced.
        // Decrypts cleanly but is not a single-use id.
        expect(present(SURVEY_A, { suId: fakeEncrypt("not-a-cuid") })).toEqual({
          ok: false,
          reason: "not_a_cuid",
        });
        // Not something this key ever produced.
        expect(present(SURVEY_A, { suId: "iv:not-ours:tag" })).toEqual({
          ok: false,
          reason: "decryption_failed",
        });
      });
    });
  });
});
