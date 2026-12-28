import test from "node:test";
import assert from "node:assert/strict";
import { selectSkillPacks } from "../src/skill-packs.js";
import { selectFabricSkills } from "../src/fabric-skill-workflows.js";
import { planAutomaticFabricWork } from "../src/fabric-auto-workflow.js";

// Explicit semantic cases, each in English, Hindi and Roman Hindi. No remote model.
const groups = [
  [
    "debugging",
    "Our build failed on Linux",
    "लिनक्स पर बिल्ड फेल हो गई",
    "Linux par build fail ho gayi",
  ],
  [
    "debugging",
    "Diagnose the startup crash",
    "ऐप खुलते ही क्रैश हो रहा है",
    "app start hote hi crash hota hai",
  ],
  [
    "debugging",
    "Investigate a CI timeout",
    "सीआई में टाइमआउट आ रहा है",
    "CI timeout ka karan dekho",
  ],
  [
    "security-hardening",
    "Audit repository permissions",
    "रिपॉजिटरी की अनुमतियाँ देखो",
    "repo ki permission check karo",
  ],
  [
    "release-readiness",
    "Verify the installer before publishing",
    "इंस्टॉलर की जाँच करो",
    "installer ki janch karna",
  ],
  [
    "release-readiness",
    "Check the signed release on Linux",
    "हस्ताक्षरित रिलीज़ की पुष्टि करो",
    "signed release ko verify karo",
  ],
  [
    "context-budget",
    "Resume work from our last handoff",
    "पिछले चेकपॉइंट से आगे बढ़ो",
    "pichhle checkpoint se aage badho",
  ],
  [
    "context-budget",
    "Continue the last coding session",
    "पिछली चैट से कोडिंग जारी करो",
    "pichhli chat se coding jaari rakho",
  ],
  [
    "independent-review",
    "Run the tests in parallel worktrees",
    "अलग शाखाओं में समानांतर परीक्षण करो",
    "parallel worktree par test chalao",
  ],
  [
    "migration-rollback",
    "Rehearse a schema migration",
    "डेटाबेस माइग्रेशन की वापसी जाँचो",
    "database migration ka rollback dekho",
  ],
  [
    "windows-update-recovery",
    "Check the Windows signed updater",
    "विंडोज़ अपडेट का रोलबैक जाँचो",
    "Windows updater ka rollback dekho",
  ],
  [
    "browser-form-verification",
    "Check browser form validation",
    "ब्राउज़र फ़ॉर्म की जाँच करो",
    "browser form verify karo",
  ],
  [
    "queue-reliability",
    "Test duplicate delivery on queue retry",
    "कतार में एक ही काम दो बार चल रहा है",
    "queue retry me duplicate delivery rokna",
  ],
  [
    "graphics-profiling",
    "Measure frame pacing and render latency",
    "जीपीयू का प्रदर्शन मापो",
    "GPU performance naap kar dikhao",
  ],
  [
    "multilingual-routing",
    "Evaluate multilingual routing",
    "बिना टैग के टूल चयन जाँचो",
    "bina tag ke tool selection dekho",
  ],
  [
    null,
    "Is my train running late?",
    "मेरी ट्रेन कब पहुँचेगी",
    "train kitni late hai",
  ],
  [
    null,
    "What is the movie release date?",
    "नई फ़िल्म की रिलीज़ कब है",
    "nayi movie ki release kab hai",
  ],
  [
    null,
    "Help polish my resume",
    "नौकरी के लिए बायोडाटा लिखो",
    "naukri ke liye resume banana hai",
  ],
  [
    null,
    "Give me a weather update",
    "आज के मौसम का अपडेट बताओ",
    "mausam ka update do",
  ],
  [
    null,
    "How do I fix a leaking tap?",
    "नल से पानी टपक रहा है",
    "nal ka leakage fix kaise kare",
  ],
];
for (const [index, [expected, ...texts]] of groups.entries()) {
  for (const [i, objective] of texts.entries()) {
    test(
      "routing " +
        ["en", "hi", "hi-Latn"][i] +
        " " +
        (index + 1) +
        " " +
        objective,
      () => {
        const inputs = { objective };
        const ids = [
          ...selectSkillPacks(inputs),
          ...selectFabricSkills(inputs),
        ].map((x) => x.id);
        if (expected === null) assert.deepEqual(ids, []);
        else
          assert(
            ids.includes(expected),
            "missing " + expected + " in " + ids.join(","),
          );
        const plan = planAutomaticFabricWork(inputs);
        assert.equal(plan.generation, "NOT_EXECUTED");
        if (index >= 9 && index <= 14)
          assert(plan.selectedSkillIds.includes(expected));
      },
    );
  }
}

test("ambiguous subjects retain real engineering evidence and do not execute", () => {
  for (const [input, expected] of [
    [{ objective: "fix the weather app update" }, "release-readiness"],
    [{ objective: "fix leaking tap", changedFiles: ["src/parser.js"] }, "tdd"],
    [
      { objective: "update my resume", failureSummary: "build failed" },
      "debugging",
    ],
    [{ objective: "नौकरी के लिए resume parser का टेस्ट चलाओ" }, "tdd"],
    [{ objective: "test failed for the movie release date API" }, "debugging"],
    [{ objective: "nal ki app ka bug fix karna" }, "debugging"],
  ]) {
    assert(selectSkillPacks(input).some((pack) => pack.id === expected));
    assert.equal(planAutomaticFabricWork(input).generation, "NOT_EXECUTED");
  }
  for (const objective of [
    "I failed my driving exam",
    "क्या परीक्षा में फेल हो गया",
    "mera exam fail ho gaya",
    "browser formatting tips",
  ]) {
    assert.deepEqual(selectSkillPacks({ objective }), []);
    assert.deepEqual(selectFabricSkills({ objective }), []);
  }
});
