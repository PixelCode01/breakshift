import { createGroundTruthContract, createGroundTruthReceipt } from '@future-agi/omega-core/harness-os-contracts';
import { decidePromotion } from '@future-agi/omega-core/harness-os-promotion-kernel';
import { createPromotionLedger, verifyPromotionChain } from '@future-agi/omega-core/harness-os-runtime';
import { createOmegaEvidenceProofReceipt } from '@future-agi/omega-core/proof-receipts';
import { FileOmegaProofReceiptStore } from '@future-agi/omega-core/proof-receipt-store';

/**
 * Create the Omega Gatekeeper combining:
 * 1. Ground-Truth Contract (strong independent execution oracle required)
 * 2. Evidence Proof Receipt Store (immutable content-addressed receipts)
 * 3. Anti-Theater Promotion Kernel + add-only SonarQube rule
 * 4. SHA-256 hash-chained JSONL Promotion Ledger (survives SIGKILL, detects tampering)
 */
export function createGatekeeper({ ledgerPath, receiptsPath }) {
  const now = () => new Date().toISOString();
  const ledger = createPromotionLedger(now, { filePath: ledgerPath });
  const receiptStore = new FileOmegaProofReceiptStore(receiptsPath);

  const contract = createGroundTruthContract({
    id: 'gtc_breakshift_mutant_kill_v1',
    subjectKind: 'release',
    requiredTrustTier: 'strong',
    allowedOracleKinds: ['execution'],
    maxReceiptAgeMs: 60 * 60 * 1000,
  });

  async function evaluateAndRecord({
    mutant,
    mutantKilled,
    cleanSuitePassed,
    sonarAudit,
    sonarCloud = null,
    producerId = 'tirion-surgeon',
    verifierId = 'breakshift-gatekeeper',
  }) {
    const sonarCloudBlocked = sonarCloud?.configured === true && sonarCloud.passed === false;
    const sonarPassed = sonarAudit.passed && !sonarCloudBlocked;

    const checks = [
      {
        id: 'mutant-killed',
        status: mutantKilled ? 'passed' : 'failed',
        assertions: [
          mutantKilled
            ? `New test fails against mutant ${mutant.id}`
            : `New test failed to kill mutant ${mutant.id}`,
        ],
        oracleKind: 'execution',
        trustTier: 'strong',
      },
      {
        id: 'clean-suite-pass',
        status: cleanSuitePassed ? 'passed' : 'failed',
        assertions: [
          cleanSuitePassed
            ? 'Full test suite passes against clean production code'
            : 'Test suite failed against clean production code',
        ],
        oracleKind: 'execution',
        trustTier: 'strong',
      },
    ];

    const evidenceReceipt = createOmegaEvidenceProofReceipt({
      surface: 'breakshift-gatekeeper',
      subject: { kind: 'mutant-fix', id: mutant.id },
      generatedAt: now(),
      checks: [
        ...checks.map((c) => ({ id: c.id, status: c.status, assertions: c.assertions })),
        {
          id: 'sonarqube-gate',
          status: sonarPassed ? 'passed' : 'failed',
          assertions: [
            sonarPassed
              ? 'Static cleanliness and configured SonarQube gate passed'
              : buildSonarFailureMessage(sonarAudit, sonarCloud),
          ],
        },
      ],
      metadata: {
        file: mutant.file,
        line: mutant.line,
        category: mutant.category,
        sonarFindings: sonarAudit.findings.length,
        sonarCloudStatus: sonarCloud?.status ?? 'UNCONFIGURED',
      },
    });

    const savedProof = await receiptStore.save({
      receipt: evidenceReceipt,
      source: 'breakshift-gatekeeper',
      tags: ['mutation-testing', mutant.category, sonarPassed ? 'sonar-pass' : 'sonar-fail'],
    });

    const gtReceipt = createGroundTruthReceipt({
      subject: { kind: 'release', id: mutant.id },
      verifier: {
        id: verifierId,
        kind: 'execution',
        trustTier: 'strong',
        independent: true,
      },
      checks,
      generatedAt: now(),
    });

    const customRules = [
      {
        id: 'sonarqube_quality_gate_passed',
        code: 'sonarqube_quality_gate_failed',
        description: 'Generated tests must pass SonarQube static and remote quality checks.',
        evaluate: () => (
          sonarPassed
            ? { status: 'pass', message: 'SonarQube quality checks passed' }
            : { status: 'fail', message: buildSonarFailureMessage(sonarAudit, sonarCloud) }
        ),
      },
    ];

    const decision = decidePromotion({
      subject: { kind: 'release', id: mutant.id },
      producer: { id: producerId, kind: 'agent' },
      receipts: [gtReceipt],
      contract,
      proofReceiptRefs: [savedProof.id],
      evidenceHygiene: { passed: true, independent: true },
      customRules,
      now,
    });

    ledger.record(decision);

    const promoted = decision.decision === 'promote';
    return {
      promoted,
      decision: decision.decision,
      reason: decision.reason,
      proofReceiptId: savedProof.id,
      sonarPassed,
      ledgerSize: ledger.size(),
    };
  }

  function verifyChain() {
    return ledger.verifyChain();
  }

  function close() {
    ledger.close?.();
  }

  return {
    evaluateAndRecord,
    verifyChain,
    getLedgerEntries: () => ledger.list(),
    getProofCount: async () => (await receiptStore.list()).length,
    close,
  };
}

function buildSonarFailureMessage(sonarAudit, sonarCloud) {
  const parts = [];
  if (!sonarAudit.passed) {
    parts.push(`static issues: ${sonarAudit.findings.map((f) => f.ruleId).join(', ')}`);
  }
  if (sonarCloud?.configured && sonarCloud.passed === false) {
    parts.push(`SonarQube Cloud: ${sonarCloud.status}`);
  }
  return parts.length > 0 ? parts.join('; ') : 'SonarQube gate failed';
}

export { verifyPromotionChain };
