package edu.uclm.qute.service;

import org.json.JSONArray;
import org.springframework.stereotype.Service;

import java.util.Collections;
import java.util.List;

@Service
public class PythonScriptBuilder {

    public static String buildDeterministicScript(
            String circuitCode,
            List<Integer> inputs,
            List<Integer> outputs,
            String testSuiteJson,
            int shots,
            List<String> initValues) {

        List<Integer> safeInputs = inputs != null ? inputs : Collections.emptyList();
        List<Integer> safeOutputs = outputs != null ? outputs : Collections.emptyList();
        String safeSuite = (testSuiteJson != null && !testSuiteJson.isBlank()) ? testSuiteJson : "[]";

        StringBuilder sb = new StringBuilder();

        // Append user circuit code
        sb.append(circuitCode != null ? circuitCode : "").append("\n\n");

        // Append helper functions and imports
        appendCommonLobe(sb);

        // Define parameters
        sb.append("inputs = ").append(safeInputs).append("\n");
        sb.append("outputs = ").append(safeOutputs).append("\n");
        sb.append("shots = ").append(shots).append("\n");

        if (initValues != null) {
            sb.append("init_values = ").append(new JSONArray(initValues)).append("\n");
        } else {
            sb.append("init_values = None\n");
        }

        sb.append("test_suite = ").append(safeSuite).append("\n");

        // Execution logic: run each test case and collect verdicts
        sb.append("""
                try:
                    CuT = create_cut_circuit()
                    cut_qubits = len(list(q for qr in CuT.qregs for q in qr))
                    max_idx = max(list(inputs) + list(outputs) + [0])
                    n_qubits = max(cut_qubits, max_idx + 1)

                    # Run tests
                    verdicts = []
                    simulator = AerSimulator()
                    for inp, expected in test_suite:
                        # Normalize input
                        norm_inp = [0 if str(v).strip() == "" else int(v) for v in inp]
                        
                        # 1. Run quantum check assertion circuit to verify verdict
                        QTCC = generateQTCC_deterministic(CuT, outputs, norm_inp, expected, inputs)
                        circ = transpile(QTCC, simulator)
                        result = simulator.run(circ, shots=shots).result()
                        counts = result.get_counts()
                        verdict = counts.get('1', 0) == shots
                        
                        # 2. Run standard circuit to get the actual measured output bits
                        qr_cut = QuantumRegister(n_qubits)
                        cr_out = ClassicalRegister(len(outputs))
                        actual_circ = QuantumCircuit(qr_cut, cr_out)
                        for j, idx in enumerate(inputs):
                            try:
                                spec = norm_inp[j]
                            except:
                                spec = 0
                            _prepare_qubit(actual_circ, qr_cut, idx, spec)
                        
                        if cut_qubits > 0:
                            actual_circ.append(CuT.to_instruction(), list(qr_cut)[:cut_qubits])
                        for i, out_idx in enumerate(outputs):
                            actual_circ.measure(qr_cut[out_idx], cr_out[i])
                            
                        actual_circ_transpiled = transpile(actual_circ, simulator)
                        actual_result = simulator.run(actual_circ_transpiled, shots=shots).result()
                        actual_counts = actual_result.get_counts()
                        
                        # Find the most frequent outcome key (e.g. "01")
                        most_frequent_key = max(actual_counts, key=actual_counts.get)
                        # Qiskit key is in reversed bit order, e.g. "01" means bit 0 is 1 and bit 1 is 0
                        actual_bits = [int(char) for char in reversed(most_frequent_key)]

                        verdicts.append({
                            "input": inp,
                            "expected": expected,
                            "actual": actual_bits,
                            "verdict": verdict
                        })

                    print(json.dumps({
                        "status": "success",
                        "verdicts": verdicts
                    }))
                except Exception as e:
                    print(json.dumps({
                        "status": "error",
                        "error": str(e),
                        "traceback": traceback.format_exc()
                    }))
                """);

        return sb.toString();
    }

    public static String buildStochasticScript(
            String circuitCode,
            List<Integer> inputs,
            List<Integer> outputs,
            int shots,
            List<String> initValues) {

        List<Integer> safeInputs = inputs != null ? inputs : Collections.emptyList();
        List<Integer> safeOutputs = outputs != null ? outputs : Collections.emptyList();

        StringBuilder sb = new StringBuilder();

        // User circuit code (defines create_cut_circuit())
        sb.append(circuitCode != null ? circuitCode : "").append("\n\n");

        // Append common helpers (_prepare_qubit, imports)
        appendCommonLobe(sb);

        sb.append("inputs = ").append(safeInputs).append("\n");
        sb.append("outputs = ").append(safeOutputs).append("\n");
        sb.append("shots = ").append(shots).append("\n");
        if (initValues != null) {
            sb.append("init_values = ").append(new JSONArray(initValues)).append("\n");
        } else {
            sb.append("init_values = None\n");
        }

        sb.append("""
                try:
                    CuT = create_cut_circuit()
                    cut_qubits = len(list(q for qr in CuT.qregs for q in qr))
                    max_idx = max(list(inputs) + list(outputs) + [0])
                    n_qubits = max(cut_qubits, max_idx + 1)

                    qreg = QuantumRegister(n_qubits)
                    creg = ClassicalRegister(len(outputs))
                    circuit = QuantumCircuit(qreg, creg)

                    # Initialization supporting binary states (0, 1)
                    if init_values is not None:
                        for j, idx in enumerate(inputs):
                            spec = init_values[j] if j < len(init_values) else 0
                            _prepare_qubit(circuit, qreg, idx, spec)
                    circuit.barrier()

                    # Append CuT as instruction
                    if cut_qubits > 0:
                        circuit.append(CuT.to_instruction(), list(qreg)[:cut_qubits])
                    circuit.barrier()

                    # Measures
                    for i, out_idx in enumerate(outputs):
                        circuit.measure(qreg[out_idx], creg[i])

                    # Execution
                    simulator = AerSimulator()
                    compiled_circuit = transpile(circuit, simulator)
                    result = simulator.run(compiled_circuit, shots=shots).result()
                    histogram = result.get_counts()

                    print(json.dumps({
                        "status": "success",
                        "counts": dict(histogram)
                    }))
                except Exception as e:
                    print(json.dumps({
                        "status": "error",
                        "error": str(e),
                        "traceback": traceback.format_exc()
                    }))
                """);

        return sb.toString();
    }

    public static String buildHybridScript(
            String circuitCode,
            List<Integer> inputs,
            List<Integer> outputs,
            String inputListJson,
            int shots) {

        List<Integer> safeInputs = inputs != null ? inputs : Collections.emptyList();
        List<Integer> safeOutputs = outputs != null ? outputs : Collections.emptyList();
        String safeInputList = (inputListJson != null && !inputListJson.isBlank()) ? inputListJson : "[]";

        StringBuilder sb = new StringBuilder();

        // User circuit code (defines create_cut_circuit())
        sb.append(circuitCode != null ? circuitCode : "").append("\n\n");

        // Append common helpers (_prepare_qubit, imports)
        appendCommonLobe(sb);

        sb.append("inputs = ").append(safeInputs).append("\n");
        sb.append("outputs = ").append(safeOutputs).append("\n");
        sb.append("shots = ").append(shots).append("\n");
        sb.append("input_cases = ").append(safeInputList).append("\n");

        sb.append("""
                try:
                    CuT = create_cut_circuit()
                    cut_qubits = len(list(q for qr in CuT.qregs for q in qr))
                    max_idx = max(list(inputs) + list(outputs) + [0])
                    n_qubits = max(cut_qubits, max_idx + 1)

                    simulator = AerSimulator()
                    runs = []
                    for inp in input_cases:
                        qreg = QuantumRegister(n_qubits)
                        creg = ClassicalRegister(len(outputs))
                        circuit = QuantumCircuit(qreg, creg)

                        for j, idx in enumerate(inputs):
                            spec = inp[j] if j < len(inp) else 0
                            _prepare_qubit(circuit, qreg, idx, spec)
                        circuit.barrier()

                        if cut_qubits > 0:
                            circuit.append(CuT.to_instruction(), list(qreg)[:cut_qubits])
                        circuit.barrier()

                        for i, out_idx in enumerate(outputs):
                            circuit.measure(qreg[out_idx], creg[i])

                        compiled_circuit = transpile(circuit, simulator)
                        result = simulator.run(compiled_circuit, shots=shots).result()
                        histogram = result.get_counts()
                        runs.append({
                            "input": inp,
                            "counts": dict(histogram)
                        })

                    print(json.dumps({
                        "status": "success",
                        "runs": runs
                    }))
                except Exception as e:
                    print(json.dumps({
                        "status": "error",
                        "error": str(e),
                        "traceback": traceback.format_exc()
                    }))
                """);

        return sb.toString();
    }


    private static void appendCommonLobe(StringBuilder sb) {
        sb.append("""
                import json
                import traceback
                from qiskit import QuantumCircuit, transpile, QuantumRegister, ClassicalRegister
                from qiskit_aer import AerSimulator

                if 'create_cut_circuit' not in globals():
                    def create_cut_circuit():
                        for _name, _val in reversed(list(globals().items())):
                            if isinstance(_val, QuantumCircuit):
                                return _val
                        raise NameError("name 'create_cut_circuit' is not defined")

                def _prepare_qubit(circ: QuantumCircuit, qreg: QuantumRegister, idx: int, spec):
                    if spec is None:
                        return
                    s = str(spec).strip()
                    if s in ("0", ""):
                        return
                    if s == "1":
                        circ.x(qreg[idx])
                        return
                    raise ValueError(f"State not supported: {spec} (use 0 or 1)")

                def generateQTCC_deterministic(CuT, CuT_output_indexes, input_values, result, input_indexes):
                    QTCC = QuantumCircuit()
                    CuT_registers = []
                    for register in CuT.qregs:
                        for qubit in register:
                            CuT_registers.append(qubit)
                    cut_qubits = len(CuT_registers)
                    max_idx = max(list(input_indexes) + list(CuT_output_indexes) + [0])
                    n_qubits = max(cut_qubits, max_idx + 1)
                    CuT_qr = QuantumRegister(n_qubits, 'QTCC_input')
                    expectedValue_qr = QuantumRegister(len(CuT_output_indexes), 'expected')
                    valueCheck_qr = QuantumRegister(len(CuT_output_indexes), 'check')
                    verdict_qr = QuantumRegister(1, 'q_verdict')
                    verdict_bit = ClassicalRegister(1, 'c_verdict')
                    QTCC.add_register(CuT_qr, expectedValue_qr, valueCheck_qr, verdict_qr, verdict_bit)
                    for j, idx in enumerate(input_indexes):
                        try:
                            spec = input_values[j]
                        except:
                            spec = 0
                        _prepare_qubit(QTCC, CuT_qr, idx, spec)
                    if result is not None:
                        for i, value in enumerate(result):
                            try:
                                if int(value) == 1:
                                    QTCC.x(expectedValue_qr[i])
                            except:
                                pass
                    QTCC.barrier(CuT_qr, expectedValue_qr, valueCheck_qr, verdict_qr)
                    if cut_qubits > 0:
                        QTCC.append(CuT.to_instruction(), list(CuT_qr)[:cut_qubits])
                    QTCC.barrier(CuT_qr, expectedValue_qr, valueCheck_qr, verdict_qr)
                    n_qubit = 0
                    for index in CuT_output_indexes:
                        QTCC.ccx(CuT_qr[index], expectedValue_qr[n_qubit], valueCheck_qr[n_qubit])
                        QTCC.ccx(CuT_qr[index], expectedValue_qr[n_qubit], valueCheck_qr[n_qubit], ctrl_state='00')
                        n_qubit += 1
                    QTCC.barrier(CuT_qr, expectedValue_qr, valueCheck_qr, verdict_qr)
                    QTCC.mcx(valueCheck_qr, verdict_qr)
                    QTCC.measure(verdict_qr, verdict_bit)
                    return QTCC
                """);
    }
}
