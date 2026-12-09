import test from "node:test";
import assert from "node:assert/strict";
import { leverQuestions } from "../dist/cli/ats.js";

const card = (id, json) => `<input type="hidden" value="${JSON.stringify(json).replace(/"/g, "&quot;")}" name="cards[${id}][baseTemplate]">`;
const html = `
<li class="application-question resume"><div class="application-label">Resume/CV<span class="required">✱</span></div><div class="application-field"><input type="file" name="resume"></div></li>
<li class="application-question"><div class="application-label">Full name<span class="required">✱</span></div><div class="application-field"><input type="text" name="name"></div></li>
<li class="application-question"><div class="application-label">Current company</div><div class="application-field"><input type="text" name="org"></div></li>
<li class="application-question"><div class="application-label">x</div><input type="hidden" name="resumeStorageId"></li>
${card("c1", { text: "Year", fields: [{ type: "multiple-choice", text: "Which year of studies are you in?", required: true, options: [{ text: "First" }, { text: "Second" }] }, { type: "textarea", text: "Why us?", required: false }] })}
<input type="hidden" value="${JSON.stringify({ fields: [{ type: "multiple-choice", text: "Gender", options: [{ text: "Female" }] }] }).replace(/"/g, "&quot;")}" name="surveysResponses[s1][baseTemplate]">`;

test("Lever apply page → standard fields, custom cards and an optional voluntary survey", () => {
  const questions = leverQuestions(html);
  const byName = Object.fromEntries(questions.map((question) => [question.name, question]));
  assert.deepEqual(Object.keys(byName), ["resume", "name", "org", "cards[c1][field0]", "cards[c1][field1]", "surveysResponses[s1][responses][field0]"]);
  assert.equal(byName.resume.kind, "file");
  assert.equal(byName.name.required, true);
  assert.equal(byName.name.label, "Full name");
  assert.equal(byName.org.required, false);
  assert.equal(byName["cards[c1][field0]"].widget, "radio");
  assert.deepEqual(byName["cards[c1][field0]"].options.map((option) => option.label), ["First", "Second"]);
  assert.equal(byName["cards[c1][field0]"].selector, '[name="cards[c1][field0]"]');
  assert.equal(byName["surveysResponses[s1][responses][field0]"].required, false);
  assert.match(byName["surveysResponses[s1][responses][field0]"].label, /^Voluntary self-identification/);
});
