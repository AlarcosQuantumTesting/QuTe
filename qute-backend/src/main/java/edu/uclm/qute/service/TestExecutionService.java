package edu.uclm.qute.service;

import edu.uclm.qute.model.TestExecutionRequest;
import edu.uclm.qute.runner.RemoteCodeRunner;
import edu.uclm.qute.runner.QuantumRunnerResult;
import org.json.JSONArray;
import org.json.JSONObject;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

@Service
public class TestExecutionService {

    @Value("${proxy.url}")
    private String proxyUrl;

    @Value("${remote.runner.url}")
    private String remoteRunnerUrl;

    public Map<String, Object> runDeterministic(TestExecutionRequest request) {
        int safeShots = request.getShots() > 0 ? request.getShots() : 1024;
        String script = PythonScriptBuilder.buildDeterministicScript(
                request.getCircuitCode(),
                request.getInputs(),
                request.getOutputs(),
                request.getTestSuite(),
                safeShots,
                request.getInitValues()
        );

        QuantumRunnerResult result = RemoteCodeRunner.execute(
                script,
                proxyUrl,
                remoteRunnerUrl
        );

        if (result.getExitCode() != 0) {
            throw new RuntimeException("Python execution failed: " + result.getStderr());
        }

        JSONObject json = parseJsonFromStdout(result.getStdout());
        if ("error".equals(json.optString("status"))) {
            throw new RuntimeException("Python execution error: " + json.optString("error") + "\n" + json.optString("traceback"));
        }

        return json.toMap();
    }

    public Map<String, Object> runStochastic(TestExecutionRequest request) {
        int safeShots = request.getShots() > 0 ? request.getShots() : 1024;
        Double safeErrorRange = (request.getErrorRange() != null && request.getErrorRange() >= 0.0)
                ? request.getErrorRange()
                : 0.0;

        // 1. Build Qiskit script (circuit + inputs + measures + execution)
        String script = PythonScriptBuilder.buildStochasticScript(
                request.getCircuitCode(),
                request.getInputs(),
                request.getOutputs(),
                safeShots,
                request.getInitValues()
        );

        // 2. Execute remotely
        QuantumRunnerResult result = RemoteCodeRunner.execute(
                script,
                proxyUrl,
                remoteRunnerUrl
        );

        if (result.getExitCode() != 0) {
            throw new RuntimeException("Python execution failed: " + result.getStderr());
        }

        // 3. Parse standard JSON output from Python script
        JSONObject json = parseJsonFromStdout(result.getStdout());
        if ("error".equals(json.optString("status"))) {
            throw new RuntimeException("Python execution error: " + json.optString("error") + "\n" + json.optString("traceback"));
        }

        JSONObject countsJson = json.has("counts") ? json.getJSONObject("counts") : json;
        Map<String, Object> counts = countsJson.toMap();

        // 4. Compare execution results with test cases in Java
        return compareStochasticResults(
                counts,
                request.getTestSuite(),
                safeShots,
                safeErrorRange
        );
    }

    public Map<String, Object> runHybrid(TestExecutionRequest request) {
        int safeShots = request.getShots() > 0 ? request.getShots() : 1024;
        Double safeErrorRange = (request.getErrorRange() != null && request.getErrorRange() >= 0.0)
                ? request.getErrorRange()
                : 0.0;

        String rawSuite = (request.getTestSuite() != null && !request.getTestSuite().isBlank())
                ? request.getTestSuite()
                : "[]";
        JSONArray hybridSuite = new JSONArray(rawSuite);
        JSONArray inputsToRun = new JSONArray();
        List<JSONArray> expectedDistributions = new ArrayList<>();

        for (int i = 0; i < hybridSuite.length(); i++) {
            Object item = hybridSuite.get(i);
            if (item instanceof JSONObject obj) {
                inputsToRun.put(obj.optJSONArray("input") != null ? obj.getJSONArray("input") : new JSONArray());
                expectedDistributions.add(obj.optJSONArray("outputs") != null ? obj.getJSONArray("outputs") : new JSONArray());
            } else if (item instanceof JSONArray arr && arr.length() >= 2) {
                inputsToRun.put(arr.getJSONArray(0));
                expectedDistributions.add(arr.getJSONArray(1));
            }
        }

        String script = PythonScriptBuilder.buildHybridScript(
                request.getCircuitCode(),
                request.getInputs(),
                request.getOutputs(),
                inputsToRun.toString(),
                safeShots
        );

        QuantumRunnerResult result = RemoteCodeRunner.execute(
                script,
                proxyUrl,
                remoteRunnerUrl
        );

        if (result.getExitCode() != 0) {
            throw new RuntimeException("Python execution failed: " + result.getStderr());
        }

        JSONObject json = parseJsonFromStdout(result.getStdout());
        if ("error".equals(json.optString("status"))) {
            throw new RuntimeException("Python execution error: " + json.optString("error") + "\n" + json.optString("traceback"));
        }

        JSONArray runs = json.optJSONArray("runs");
        List<Map<String, Object>> hybridResults = new ArrayList<>();

        if (runs != null) {
            for (int i = 0; i < runs.length(); i++) {
                JSONObject runObj = runs.getJSONObject(i);
                JSONObject countsJson = runObj.has("counts") ? runObj.getJSONObject("counts") : new JSONObject();
                Map<String, Object> counts = countsJson.toMap();

                String expectedSuiteJson = i < expectedDistributions.size()
                        ? expectedDistributions.get(i).toString()
                        : "[]";

                Map<String, Object> compared = compareStochasticResults(
                        counts,
                        expectedSuiteJson,
                        safeShots,
                        safeErrorRange
                );

                @SuppressWarnings("unchecked")
                List<Map<String, Object>> percentages = (List<Map<String, Object>>) compared.get("percentages");
                boolean inputVerdict = true;
                if (percentages != null) {
                    for (Map<String, Object> p : percentages) {
                        if (!Boolean.TRUE.equals(p.get("unspecified")) && !Boolean.TRUE.equals(p.get("ok"))) {
                            inputVerdict = false;
                            break;
                        }
                    }
                }

                Map<String, Object> caseResult = new LinkedHashMap<>();
                caseResult.put("input", runObj.getJSONArray("input").toList());
                caseResult.put("verdict", inputVerdict);
                caseResult.put("percentages", percentages);
                hybridResults.add(caseResult);
            }
        }

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("status", "success");
        response.put("results", hybridResults);
        return response;
    }

    public static JSONObject parseJsonFromStdout(String stdout) {
        if (stdout == null || stdout.isBlank()) {
            throw new RuntimeException("No output received from Python runner.");
        }
        String trimmed = stdout.trim();
        // Extract the last line starting with '{' in case Qiskit/Aer printed warnings before the JSON
        String[] lines = trimmed.split("\\r?\\n");
        for (int i = lines.length - 1; i >= 0; i--) {
            String line = lines[i].trim();
            if (line.startsWith("{") && line.endsWith("}")) {
                return new JSONObject(line);
            }
        }
        return new JSONObject(trimmed);
    }

    /**
     * Compares the raw execution counts from the quantum circuit against the test suite.
     * Counts come directly from the circuit execution stdout (no wrapper JSON).
     * 
     * @param counts        Raw counts from circuit execution (e.g. {"01": 512, "10": 512})
     * @param testSuiteJson JSON string: [[expected_output_bits, expected_probability], ...]
     * @param shots         Number of shots used in the simulation
     * @param errorRange    Tolerance for probability comparison (nullable)
     * @return Complete result map in the format expected by the frontend
     */
    private Map<String, Object> compareStochasticResults(
            Map<String, Object> counts,
            String testSuiteJson,
            int shots,
            Double errorRange) {

        if (counts == null) {
            counts = new LinkedHashMap<>();
        }

        JSONArray testSuite = new JSONArray(testSuiteJson);
        List<Map<String, Object>> percentages = new ArrayList<>();
        Set<String> expectedKeys = new HashSet<>();

        for (int i = 0; i < testSuite.length(); i++) {
            JSONArray testCase = testSuite.getJSONArray(i);
            JSONArray expectedOut = testCase.getJSONArray(0);

            // Parse expected probability
            Double expectedPercent = parseExpectedPercent(testCase);

            // Convert expected output bits to counts key (Qiskit uses reversed bit order)
            String key = bitsToKey(expectedOut);
            expectedKeys.add(key);

            // Look up hits in counts
            int nHits = 0;
            if (counts.containsKey(key)) {
                nHits = ((Number) counts.get(key)).intValue();
            }
            double percent = Math.round((nHits / (double) shots) * 100.0 * 100.0) / 100.0;

            // Determine verdict
            boolean ok;
            if (expectedPercent != null && errorRange != null) {
                // Must be within [expectedPercent - errorRange, expectedPercent + errorRange]
                ok = percent >= (expectedPercent - errorRange)
                  && percent <= (expectedPercent + errorRange);
            } else if (expectedPercent != null) {
                ok = percent >= expectedPercent;
            } else {
                ok = percent >= 50.0;
            }

            // Build result entry matching frontend format
            Map<String, Object> entry = new LinkedHashMap<>();
            List<Integer> outputList = new ArrayList<>();
            for (int j = 0; j < expectedOut.length(); j++) {
                outputList.add(expectedOut.getInt(j));
            }
            entry.put("output", outputList);
            entry.put("counts", nHits);
            entry.put("percent", percent);
            entry.put("expected_percent", expectedPercent);
            entry.put("tolerance", errorRange);
            entry.put("ok", ok);

            percentages.add(entry);
        }

        // Add outcomes that occurred but were not part of the defined test cases
        for (String countKey : counts.keySet()) {
            if (!expectedKeys.contains(countKey)) {
                int nHits = ((Number) counts.get(countKey)).intValue();
                double percent = Math.round((nHits / (double) shots) * 100.0 * 100.0) / 100.0;

                Map<String, Object> entry = new LinkedHashMap<>();
                List<Integer> outputList = new ArrayList<>();
                // Reverse Qiskit countKey back to output bit order
                for (int j = countKey.length() - 1; j >= 0; j--) {
                    outputList.add(Character.getNumericValue(countKey.charAt(j)));
                }

                entry.put("output", outputList);
                entry.put("counts", nHits);
                entry.put("percent", percent);
                entry.put("expected_percent", null);
                entry.put("tolerance", errorRange);
                entry.put("ok", true); // Unspecified outcomes do not cause failure since they are ignored
                entry.put("unspecified", true);

                percentages.add(entry);
            }
        }

        // Build final result (no circuit images in stochastic flow)
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("status", "success");
        result.put("percentages", percentages);

        return result;
    }

    /**
     * Converts expected output bits to a Qiskit counts key (reversed bit order).
     * e.g. [1, 0] → "01"
     */
    private String bitsToKey(JSONArray bits) {
        StringBuilder sb = new StringBuilder();
        for (int i = bits.length() - 1; i >= 0; i--) {
            sb.append(bits.getInt(i));
        }
        return sb.toString();
    }

    /**
     * Parses the expected probability from a test case.
     * Handles both direct numbers and single-element arrays.
     * Normalizes 0.0-1.0 range to percentage.
     */
    private Double parseExpectedPercent(JSONArray testCase) {
        if (testCase.length() < 2 || testCase.isNull(1)) {
            return null;
        }

        Object probObj = testCase.get(1);

        // Handle array wrapping: [[output], [prob]] → unwrap [prob]
        if (probObj instanceof JSONArray probArray) {
            if (probArray.length() == 0) return null;
            probObj = probArray.get(0);
        }

        try {
            double value = Double.parseDouble(probObj.toString());
            if (value >= 0.0 && value <= 1.0) {
                return Math.round(value * 100.0 * 100.0) / 100.0;
            } else {
                return Math.round(value * 100.0) / 100.0;
            }
        } catch (NumberFormatException e) {
            return null;
        }
    }
}
