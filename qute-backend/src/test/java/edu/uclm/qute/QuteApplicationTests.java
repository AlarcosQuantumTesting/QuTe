package edu.uclm.qute;

import edu.uclm.qute.service.ConverterService;
import edu.uclm.qute.service.PythonScriptBuilder;
import edu.uclm.qute.service.TestExecutionService;
import org.json.JSONObject;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest
class QuteApplicationTests {

    @Autowired
    private ConverterService converterService;

    @Test
    void contextLoads() {
        assertNotNull(converterService);
    }

    @Test
    void converterHandlesControlledSGateAndNegatedControlInQiskit() {
        String quirkJson = "{\"cols\":[[\"◦\",\"Z^½\"]]}";
        String qiskitCode = converterService.convert(quirkJson, "qiskit");
        assertTrue(qiskitCode.contains("qc.x(qreg[0])"));
        assertTrue(qiskitCode.contains("qc.cp(np.pi/2, qreg[0], qreg[1])"));
    }

    @Test
    void converterCalculatesMaxQubitsAcrossAllColumnsInQsharp() {
        String quirkJson = "{\"cols\":[[\"H\"],[1,1,\"X\"]]}";
        String qsharpCode = converterService.convert(quirkJson, "qsharp");
        assertTrue(qsharpCode.contains("using (qs = Qubit[3])"));
    }

    @Test
    void pythonScriptBuilderEnforcesStrictDeterministicVerdictAndStochasticInitStates() {
        String detScript = PythonScriptBuilder.buildDeterministicScript(
                "def create_cut_circuit():\n    pass",
                List.of(0, 1),
                List.of(0, 1),
                "[[[\"h\", 0], [1, 1]]]",
                1024,
                null
        );
        assertTrue(detScript.contains("verdict = counts.get('1', 0) == shots"));

        String stochScript = PythonScriptBuilder.buildStochasticScript(
                "def create_cut_circuit():\n    pass",
                List.of(0, 1),
                List.of(0, 1),
                1024,
                List.of("h", "1")
        );
        assertTrue(stochScript.contains("_prepare_qubit(circuit, qreg, idx, spec)"));
        assertTrue(stochScript.contains("\"counts\": dict(histogram)"));
    }

    @Test
    void parseJsonFromStdoutIgnoresLeadingWarnings() {
        String noisyOutput = "DeprecationWarning: qiskit.some_module is deprecated\n{\"status\":\"success\",\"valid\":true}";
        JSONObject parsed = TestExecutionService.parseJsonFromStdout(noisyOutput);
        assertEquals("success", parsed.getString("status"));
        assertTrue(parsed.getBoolean("valid"));
    }

    @Test
    void hybridScriptAndCustomQuirkGatesAreGeneratedCorrectly() {
        String hybridScript = PythonScriptBuilder.buildHybridScript(
                "def create_cut_circuit():\n    pass",
                List.of(0, 1),
                List.of(2, 3),
                "[[0, 0], [0, 1], [1, 0], [1, 1]]",
                1024
        );
        assertTrue(hybridScript.contains("for inp in input_cases:"));
        assertTrue(hybridScript.contains("\"runs\": runs"));

        String customGateQuirk = "{\"cols\":[[\"~g1\"]],\"gates\":[{\"id\":\"~g1\",\"circuit\":{\"cols\":[[\"H\"],[\"•\",\"X\"]]}}]}";
        String qiskitCode = converterService.convert(customGateQuirk, "qiskit");
        assertTrue(qiskitCode.contains("QuantumRegister(2, 'q')"));
        assertTrue(qiskitCode.contains("qc.h(qreg[0])"));
        assertTrue(qiskitCode.contains("qc.cx(qreg[0], qreg[1])"));
    }

    @Test
    void converterSupportsQuCoGroverPhaseColumnsAndGrenobleMatrixGates() {
        String groverAndMatrixQuirk = "{\"cols\":[[\"~ry\"],[\"•\",\"•\"]],\"gates\":[{\"id\":\"~ry\",\"matrix\":\"{{0.70710678,-0.70710678},{0.70710678,0.70710678}}\"}]}";
        String qiskitCode = converterService.convert(groverAndMatrixQuirk, "qiskit");
        assertTrue(qiskitCode.contains("UnitaryGate(np.array("));
        assertTrue(qiskitCode.contains("qc.cz(qreg[0], qreg[1])"));
    }

}
