package edu.uclm.qute.runner;

import java.io.File;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

import org.json.JSONArray;
import org.json.JSONObject;
import org.springframework.http.HttpEntity;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestTemplate;

public class RemoteCodeRunner {

    private static final RestTemplate REST_TEMPLATE = createConfiguredRestTemplate();

    private static RestTemplate createConfiguredRestTemplate() {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(10));
        factory.setReadTimeout(Duration.ofSeconds(60));
        return new RestTemplate(factory);
    }

    /**
     * Executes a Python script remotely via the centralized proxy.
     * 
     * The proxy receives the code list and forwards it to the remote runner server.
     * URL pattern: proxyUrl?url=remoteRunnerUrl
     * 
     * Request body: List<String> with a single code entry
     * Response: {"results": [{"stdout": "..."}]}
     */
    public static QuantumRunnerResult execute(String scriptContent, String proxyUrl, String remoteRunnerUrl) {
        if ("local".equalsIgnoreCase(remoteRunnerUrl) || proxyUrl == null || proxyUrl.isBlank()) {
            return executeLocally(scriptContent);
        }
        try {
            String url = proxyUrl + "?url=" + remoteRunnerUrl;

            List<String> codes = new ArrayList<>();
            codes.add(scriptContent);

            HttpEntity<List<String>> request = new HttpEntity<>(codes);
            ResponseEntity<String> response = REST_TEMPLATE.postForEntity(new URI(url), request, String.class);

            if (!response.getStatusCode().is2xxSuccessful() || response.getBody() == null) {
                return new QuantumRunnerResult(-1, "",
                        "Error from Proxy: " + response.getStatusCode());
            }

            JSONObject responseJson = new JSONObject(response.getBody());

            if (responseJson.optString("error", null) != null) {
                return new QuantumRunnerResult(-1, "",
                        "Remote runner error: " + responseJson.getString("error"));
            }

            JSONArray resultsArray = responseJson.getJSONArray("results");
            if (resultsArray.length() == 0) {
                return new QuantumRunnerResult(-1, "", "No results returned from remote runner");
            }

            JSONObject firstResult = resultsArray.getJSONObject(0);
            int returnCode = firstResult.optInt("returncode", 0);
            String stdout = firstResult.optString("stdout", "");
            String stderr = firstResult.optString("stderr", "");

            return new QuantumRunnerResult(returnCode, stdout, stderr);

        } catch (Exception e) {
            return new QuantumRunnerResult(-1, "",
                    "Failed remote execution via proxy: " + e.getMessage());
        }
    }

    private static QuantumRunnerResult executeLocally(String scriptContent) {
        Path tempScript = null;
        try {
            tempScript = Files.createTempFile("qute_script_", ".py");
            Files.writeString(tempScript, scriptContent, StandardCharsets.UTF_8);

            ProcessBuilder pb = new ProcessBuilder("python", tempScript.toAbsolutePath().toString());
            Process process = pb.start();
            boolean finished = process.waitFor(60, TimeUnit.SECONDS);
            if (!finished) {
                process.destroyForcibly();
                return new QuantumRunnerResult(-1, "", "Local Python execution timed out after 60 seconds.");
            }
            String stdout = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            String stderr = new String(process.getErrorStream().readAllBytes(), StandardCharsets.UTF_8);
            return new QuantumRunnerResult(process.exitValue(), stdout, stderr);
        } catch (Exception e) {
            return new QuantumRunnerResult(-1, "", "Failed local Python execution: " + e.getMessage());
        } finally {
            if (tempScript != null) {
                try {
                    Files.deleteIfExists(tempScript);
                } catch (Exception ignored) {
                }
            }
        }
    }
}
