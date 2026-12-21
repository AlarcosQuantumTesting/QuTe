package edu.uclm.qute.service;

import org.json.JSONArray;
import org.json.JSONObject;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

@Service
public class ConverterService {

    private static final Pattern INNER_BRACKETS_PATTERN = Pattern.compile("\\{[^{}]*\\}");

    private static final List<String> SUPPORTED_UNITARY_GATES = List.of(
            "H", "X", "Y", "Z",
            "Z^½", "Z^-½", "Z^¼", "Z^-¼", "Z^⅛", "Z^-⅛",
            "S", "T",
            "X^½", "X^-½", "X^¼", "X^-¼", "X^⅛", "X^-⅛",
            "Y^½", "Y^-½", "Y^¼", "Y^-¼", "Y^⅛", "Y^-⅛",
            "Rxft", "Ryft", "Rzft",
            "X^ft", "Y^ft", "Z^ft"
    );

    private static final Map<String, String> QISKIT_GATE_MAP = Map.ofEntries(
            Map.entry("H", "h"),
            Map.entry("X", "x"),
            Map.entry("Y", "y"),
            Map.entry("Z", "z"),
            Map.entry("Z^½", "s"),
            Map.entry("S", "s"),
            Map.entry("Z^-½", "sdg"),
            Map.entry("Z^¼", "t"),
            Map.entry("T", "t"),
            Map.entry("Z^-¼", "tdg"),
            Map.entry("X^½", "sx"),
            Map.entry("X^-½", "sxdg")
    );

    private static final Map<String, String> QSHARP_GATE_MAP = Map.of(
            "H", "H",
            "X", "X",
            "Y", "Y",
            "Z", "Z",
            "Z^½", "S",
            "Z^¼", "T"
    );

    public String convert(String quirkJson, String language) {
        if (quirkJson == null || quirkJson.isBlank()) {
            throw new IllegalArgumentException("El JSON de Quirk no puede estar vacío.");
        }
        JSONObject rawJson = new JSONObject(quirkJson);
        JSONObject jsonData = unwrapQuirkRoot(rawJson);

        if ("qiskit".equalsIgnoreCase(language)) {
            return generateAlgorithmQiskit("qc", jsonData);
        } else if ("qsharp".equalsIgnoreCase(language)) {
            return generateQsharpCode("QuantumProgram", jsonData);
        } else {
            throw new IllegalArgumentException("Language not supported: " + language);
        }
    }

    private JSONObject unwrapQuirkRoot(JSONObject jsonData) {
        if (jsonData.has("cols")) {
            return jsonData;
        }
        if (jsonData.has("circuit") && jsonData.optJSONObject("circuit") != null) {
            JSONObject inner = jsonData.getJSONObject("circuit");
            if (inner.has("cols")) {
                return inner;
            }
        }
        if (jsonData.has("quirkCode") && jsonData.optJSONObject("quirkCode") != null) {
            JSONObject inner = jsonData.getJSONObject("quirkCode");
            if (inner.has("cols")) {
                return inner;
            }
            if (inner.has("circuit") && inner.optJSONObject("circuit") != null) {
                return inner.getJSONObject("circuit");
            }
        }
        return jsonData;
    }

    private Map<String, JSONObject> extractCustomGates(JSONObject jsonData) {
        Map<String, JSONObject> map = new HashMap<>();
        JSONArray gates = jsonData.optJSONArray("gates");
        if (gates != null) {
            for (int i = 0; i < gates.length(); i++) {
                JSONObject g = gates.optJSONObject(i);
                if (g != null && g.has("id")) {
                    map.put(g.optString("id"), g);
                }
            }
        }
        return map;
    }

    private String generateAlgorithmQiskit(String circuitName, JSONObject jsonData) {
        JSONArray steps = jsonData.optJSONArray("cols");
        if (steps == null) {
            steps = new JSONArray();
        }

        Map<String, JSONObject> customGatesMap = extractCustomGates(jsonData);
        int numQubits = Math.max(1, calculateNumQubits(jsonData, steps, customGatesMap));

        StringBuilder code = new StringBuilder();
        code.append("import matplotlib.pyplot as plt\n")
            .append("import numpy as np\n")
            .append("from qiskit import QuantumCircuit, transpile, QuantumRegister, ClassicalRegister\n")
            .append("from qiskit.circuit.library import UnitaryGate\n")
            .append("from qiskit_aer import AerSimulator\n")
            .append("from math import gcd\n")
            .append("from numpy.random import randint\n")
            .append("import pandas as pd\n")
            .append("import importlib.util\n")
            .append("from fractions import Fraction\n\n")
            .append("def create_cut_circuit():\n")
            .append("    ").append(circuitName).append(" = QuantumCircuit()\n")
            .append(String.format("    qreg = QuantumRegister(%d, 'q')\n", numQubits))
            .append(String.format("    %s.add_register(qreg)\n", circuitName));

        code.append(generateStepsCode(circuitName, steps, 0, List.of(), customGatesMap, new HashSet<>()));

        code.append(String.format("    return %s\n", circuitName));
        return code.toString();
    }

    private int calculateNumQubits(JSONObject jsonData, JSONArray steps, Map<String, JSONObject> customGatesMap) {
        Map<String, Integer> calculatedHeights = new HashMap<>();
        Set<String> calculating = new HashSet<>();
        int maxQubits = getStepsMaxQubits(steps, customGatesMap, calculatedHeights, calculating);
        if (jsonData.has("qubits")) {
            maxQubits = Math.max(maxQubits, jsonData.optInt("qubits", 0));
        }
        return maxQubits;
    }

    private int getStepsMaxQubits(
            JSONArray steps,
            Map<String, JSONObject> customGatesMap,
            Map<String, Integer> calculatedHeights,
            Set<String> calculating) {
        if (steps == null) {
            return 0;
        }
        int maxQubits = 0;
        for (int c = 0; c < steps.length(); c++) {
            JSONArray col = steps.optJSONArray(c);
            if (col != null) {
                for (int i = 0; i < col.length(); i++) {
                    Object cell = col.opt(i);
                    if (isCellEmpty(cell)) {
                        continue;
                    }
                    int h = getGateHeight(cell, customGatesMap, calculatedHeights, calculating);
                    maxQubits = Math.max(maxQubits, i + h);
                }
            }
        }
        return maxQubits;
    }

    private boolean isCellEmpty(Object cell) {
        if (cell == null || JSONObject.NULL.equals(cell)) {
            return true;
        }
        if (cell instanceof Number num && num.intValue() == 1) {
            return true;
        }
        return cell instanceof String s && ("1".equals(s.trim()) || s.trim().isEmpty());
    }

    private String extractGateId(Object cell) {
        if (cell instanceof String s) {
            return s;
        }
        if (cell instanceof JSONObject obj && obj.has("id")) {
            return obj.optString("id", null);
        }
        return null;
    }

    private String extractGateArg(Object cell) {
        if (cell instanceof JSONObject obj && obj.has("arg")) {
            return obj.optString("arg", null);
        }
        return null;
    }

    private int getGateHeight(
            Object cell,
            Map<String, JSONObject> customGatesMap,
            Map<String, Integer> calculatedHeights,
            Set<String> calculating) {
        String id = extractGateId(cell);
        if (id != null && id.startsWith("~") && customGatesMap.containsKey(id)) {
            return getCustomGateHeight(customGatesMap.get(id), customGatesMap, calculatedHeights, calculating);
        }
        return 1;
    }

    private int getCustomGateHeight(
            JSONObject customGate,
            Map<String, JSONObject> customGatesMap,
            Map<String, Integer> calculatedHeights,
            Set<String> calculating) {
        if (customGate == null) {
            return 1;
        }
        String id = customGate.optString("id", "");
        if (calculatedHeights.containsKey(id)) {
            return calculatedHeights.get(id);
        }
        if (calculating.contains(id)) {
            return 1;
        }
        calculating.add(id);

        int height = 1;
        if (customGate.has("matrix")) {
            Object matrixObj = customGate.opt("matrix");
            int numRows = 0;
            if (matrixObj instanceof JSONArray arr) {
                numRows = arr.length();
            } else if (matrixObj instanceof String mStr) {
                Matcher matcher = INNER_BRACKETS_PATTERN.matcher(mStr);
                while (matcher.find()) {
                    numRows++;
                }
            }
            if (numRows > 0) {
                height = (int) Math.round(Math.log(numRows) / Math.log(2));
            }
        } else if (customGate.has("circuit") && customGate.optJSONObject("circuit") != null) {
            JSONArray subCols = customGate.getJSONObject("circuit").optJSONArray("cols");
            height = Math.max(1, getStepsMaxQubits(subCols, customGatesMap, calculatedHeights, calculating));
        }

        height = Math.max(1, height);
        calculating.remove(id);
        calculatedHeights.put(id, height);
        return height;
    }

    private String generateStepsCode(
            String circuitName,
            JSONArray steps,
            int qubitOffset,
            List<Integer> inheritedControls,
            Map<String, JSONObject> customGatesMap,
            Set<String> visiting) {
        if (steps == null) {
            return "";
        }
        StringBuilder code = new StringBuilder();
        for (int i = 0; i < steps.length(); i++) {
            JSONArray step = steps.optJSONArray(i);
            if (step != null) {
                code.append(generateStepCode(circuitName, step, qubitOffset, inheritedControls, customGatesMap, visiting));
            }
        }
        return code.toString();
    }

    private String generateStepCode(
            String circuitName,
            JSONArray step,
            int qubitOffset,
            List<Integer> inheritedControls,
            Map<String, JSONObject> customGatesMap,
            Set<String> visiting) {
        List<Integer> stepControlQubits = new ArrayList<>();
        List<Boolean> stepControlValues = new ArrayList<>();
        extractControls(step, qubitOffset, stepControlQubits, stepControlValues);

        List<Integer> allControls = new ArrayList<>(inheritedControls);
        for (Integer c : stepControlQubits) {
            if (!allControls.contains(c)) {
                allControls.add(c);
            }
        }
        boolean controlled = !allControls.isEmpty();

        StringBuilder code = new StringBuilder();

        // Pre-apply X on negated controls ('◦') in this step
        for (int i = 0; i < stepControlQubits.size(); i++) {
            if (!Boolean.TRUE.equals(stepControlValues.get(i))) {
                code.append(String.format("    %s.x(qreg[%d])\n", circuitName, stepControlQubits.get(i)));
            }
        }

        List<Integer> swapQubits = new ArrayList<>();
        boolean hasTargetGate = false;

        for (int localIdx = 0; localIdx < step.length(); localIdx++) {
            Object gateObj = step.opt(localIdx);
            if (isCellEmpty(gateObj)) {
                continue;
            }
            String gateId = extractGateId(gateObj);
            if (gateId == null || "•".equals(gateId) || "◦".equals(gateId) || "Measure".equalsIgnoreCase(gateId)) {
                continue;
            }

            int targetQubit = qubitOffset + localIdx;

            if ("Swap".equals(gateId)) {
                swapQubits.add(targetQubit);
                hasTargetGate = true;
            } else if (gateId.startsWith("~") && customGatesMap.containsKey(gateId)) {
                hasTargetGate = true;
                if (!visiting.contains(gateId)) {
                    visiting.add(gateId);
                    JSONObject customGate = customGatesMap.get(gateId);
                    code.append(emitCustomGate(circuitName, customGate, targetQubit, allControls, customGatesMap, visiting));
                    visiting.remove(gateId);
                }
            } else if (SUPPORTED_UNITARY_GATES.contains(gateId)) {
                hasTargetGate = true;
                String arg = extractGateArg(gateObj);
                code.append(emitUnitaryGate(circuitName, gateId, arg, targetQubit, allControls));
            }
        }

        if (swapQubits.size() == 2) {
            int s0 = swapQubits.get(0);
            int s1 = swapQubits.get(1);
            if (!controlled) {
                code.append(String.format("    %s.swap(qreg[%d], qreg[%d])\n", circuitName, s0, s1));
            } else if (allControls.size() == 1) {
                code.append(String.format("    %s.cswap(qreg[%d], qreg[%d], qreg[%d])\n", circuitName, allControls.get(0), s0, s1));
            } else {
                String ctrlList = allControls.stream().map(c -> "qreg[" + c + "]").collect(Collectors.joining(", "));
                code.append(String.format("    %s.cx(qreg[%d], qreg[%d])\n", circuitName, s1, s0));
                code.append(String.format("    %s.mcx([%s, qreg[%d]], qreg[%d])\n", circuitName, ctrlList, s0, s1));
                code.append(String.format("    %s.cx(qreg[%d], qreg[%d])\n", circuitName, s1, s0));
            }
        } else if (!hasTargetGate && allControls.size() >= 2) {
            // In Quirk, a column with only controls (• / ◦) and no target gate is a multi-controlled Z phase flip
            int target = allControls.get(allControls.size() - 1);
            List<Integer> ctrls = allControls.subList(0, allControls.size() - 1);
            code.append(emitUnitaryGate(circuitName, "Z", null, target, ctrls));
        }

        // Uncompute X on negated controls ('◦') in this step
        for (int i = 0; i < stepControlQubits.size(); i++) {
            if (!Boolean.TRUE.equals(stepControlValues.get(i))) {
                code.append(String.format("    %s.x(qreg[%d])\n", circuitName, stepControlQubits.get(i)));
            }
        }

        return code.toString();
    }

    private String emitCustomGate(
            String circuitName,
            JSONObject customGate,
            int targetQubit,
            List<Integer> allControls,
            Map<String, JSONObject> customGatesMap,
            Set<String> visiting) {
        if (customGate == null) {
            return "";
        }
        if (customGate.has("circuit") && customGate.optJSONObject("circuit") != null) {
            JSONArray subCols = customGate.getJSONObject("circuit").optJSONArray("cols");
            return generateStepsCode(circuitName, subCols, targetQubit, allControls, customGatesMap, visiting);
        }
        if (customGate.has("matrix")) {
            String pyMatrix = parseQuirkMatrixToPython(customGate.opt("matrix"));
            int height = getCustomGateHeight(customGate, customGatesMap, new HashMap<>(), new HashSet<>());
            if (pyMatrix != null) {
                List<String> qubitRefs = new ArrayList<>();
                for (int c : allControls) {
                    qubitRefs.add("qreg[" + c + "]");
                }
                for (int k = 0; k < height; k++) {
                    qubitRefs.add("qreg[" + (targetQubit + k) + "]");
                }
                String qubitsStr = String.join(", ", qubitRefs);
                if (allControls.isEmpty()) {
                    return String.format("    %s.append(UnitaryGate(np.array(%s, dtype=complex)), [%s])\n",
                            circuitName, pyMatrix, qubitsStr);
                } else {
                    return String.format("    %s.append(UnitaryGate(np.array(%s, dtype=complex)).control(%d), [%s])\n",
                            circuitName, pyMatrix, allControls.size(), qubitsStr);
                }
            }
        }
        return "";
    }

    private String parseQuirkMatrixToPython(Object matrixObj) {
        if (matrixObj == null) {
            return null;
        }
        if (matrixObj instanceof JSONArray arr) {
            List<String> rows = new ArrayList<>();
            for (int r = 0; r < arr.length(); r++) {
                JSONArray row = arr.optJSONArray(r);
                if (row != null) {
                    List<String> cells = new ArrayList<>();
                    for (int c = 0; c < row.length(); c++) {
                        cells.add(convertQuirkComplexToken(String.valueOf(row.opt(c))));
                    }
                    rows.add("[" + String.join(", ", cells) + "]");
                }
            }
            return "[" + String.join(", ", rows) + "]";
        }
        if (matrixObj instanceof String mStr) {
            List<String> rows = new ArrayList<>();
            Matcher matcher = INNER_BRACKETS_PATTERN.matcher(mStr);
            while (matcher.find()) {
                String rowContent = matcher.group();
                rowContent = rowContent.substring(1, rowContent.length() - 1);
                String[] parts = rowContent.split(",");
                List<String> cells = new ArrayList<>();
                for (String p : parts) {
                    cells.add(convertQuirkComplexToken(p.trim()));
                }
                rows.add("[" + String.join(", ", cells) + "]");
            }
            if (!rows.isEmpty()) {
                return "[" + String.join(", ", rows) + "]";
            }
        }
        return null;
    }

    private String convertQuirkComplexToken(String token) {
        if (token == null || token.isEmpty()) {
            return "0";
        }
        String s = token.trim()
                .replace("√½", "0.7071067811865476")
                .replace("½", "0.5")
                .replace("¼", "0.25");
        // Replace trailing or standalone 'i' with '1j' / 'j'
        if ("i".equals(s) || "+i".equals(s)) {
            return "1j";
        }
        if ("-i".equals(s)) {
            return "-1j";
        }
        s = s.replaceAll("([0-9.])i\\b", "$1j");
        s = s.replaceAll("([+-])i\\b", "$11j");
        return s;
    }

    private String emitUnitaryGate(
            String circuitName,
            String gate,
            String arg,
            int targetQubit,
            List<Integer> controls) {
        // Parametric or fixed-angle rotation gates
        if ("Rxft".equals(gate) || "X^ft".equals(gate) || "X^¼".equals(gate) || "X^-¼".equals(gate) || "X^⅛".equals(gate) || "X^-⅛".equals(gate)) {
            String angle = switch (gate) {
                case "X^¼" -> "np.pi/4";
                case "X^-¼" -> "-np.pi/4";
                case "X^⅛" -> "np.pi/8";
                case "X^-⅛" -> "-np.pi/8";
                case "X^ft" -> "(" + normalizeAngleExpr(arg) + ")*np.pi";
                default -> normalizeAngleExpr(arg);
            };
            return emitRotationGate(circuitName, "rx", angle, targetQubit, controls);
        }
        if ("Ryft".equals(gate) || "Y^ft".equals(gate) || "Y^½".equals(gate) || "Y^-½".equals(gate) || "Y^¼".equals(gate) || "Y^-¼".equals(gate) || "Y^⅛".equals(gate) || "Y^-⅛".equals(gate)) {
            String angle = switch (gate) {
                case "Y^½" -> "np.pi/2";
                case "Y^-½" -> "-np.pi/2";
                case "Y^¼" -> "np.pi/4";
                case "Y^-¼" -> "-np.pi/4";
                case "Y^⅛" -> "np.pi/8";
                case "Y^-⅛" -> "-np.pi/8";
                case "Y^ft" -> "(" + normalizeAngleExpr(arg) + ")*np.pi";
                default -> normalizeAngleExpr(arg);
            };
            return emitRotationGate(circuitName, "ry", angle, targetQubit, controls);
        }
        if ("Rzft".equals(gate) || "Z^ft".equals(gate)) {
            String angle = "Z^ft".equals(gate) ? "(" + normalizeAngleExpr(arg) + ")*np.pi" : normalizeAngleExpr(arg);
            return emitRotationGate(circuitName, "rz", angle, targetQubit, controls);
        }
        if ("Z^⅛".equals(gate) || "Z^-⅛".equals(gate)) {
            String angle = "Z^⅛".equals(gate) ? "np.pi/8" : "-np.pi/8";
            return emitPhaseGate(circuitName, angle, targetQubit, controls);
        }

        String mappedGate = mapGate(gate);
        if (controls.isEmpty()) {
            return String.format("    %s.%s(qreg[%d])\n", circuitName, mappedGate, targetQubit);
        }

        int numCtrls = controls.size();
        String ctrlListStr = controls.stream().map(c -> "qreg[" + c + "]").collect(Collectors.joining(", "));

        return switch (mappedGate) {
            case "x" -> {
                if (numCtrls == 1) {
                    yield String.format("    %s.cx(qreg[%d], qreg[%d])\n", circuitName, controls.get(0), targetQubit);
                } else if (numCtrls == 2) {
                    yield String.format("    %s.ccx(qreg[%d], qreg[%d], qreg[%d])\n", circuitName, controls.get(0), controls.get(1), targetQubit);
                } else {
                    yield String.format("    %s.mcx([%s], qreg[%d])\n", circuitName, ctrlListStr, targetQubit);
                }
            }
            case "z" -> {
                if (numCtrls == 1) {
                    yield String.format("    %s.cz(qreg[%d], qreg[%d])\n", circuitName, controls.get(0), targetQubit);
                } else {
                    yield String.format("    %s.h(qreg[%d])\n    %s.mcx([%s], qreg[%d])\n    %s.h(qreg[%d])\n",
                            circuitName, targetQubit, circuitName, ctrlListStr, targetQubit, circuitName, targetQubit);
                }
            }
            case "y" -> {
                if (numCtrls == 1) {
                    yield String.format("    %s.cy(qreg[%d], qreg[%d])\n", circuitName, controls.get(0), targetQubit);
                } else {
                    yield String.format("    %s.sdg(qreg[%d])\n    %s.mcx([%s], qreg[%d])\n    %s.s(qreg[%d])\n",
                            circuitName, targetQubit, circuitName, ctrlListStr, targetQubit, circuitName, targetQubit);
                }
            }
            case "h" -> {
                if (numCtrls == 1) {
                    yield String.format("    %s.ch(qreg[%d], qreg[%d])\n", circuitName, controls.get(0), targetQubit);
                } else {
                    yield String.format("    %s.ry(np.pi/4, qreg[%d])\n    %s.mcx([%s], qreg[%d])\n    %s.ry(-np.pi/4, qreg[%d])\n",
                            circuitName, targetQubit, circuitName, ctrlListStr, targetQubit, circuitName, targetQubit);
                }
            }
            case "s" -> emitPhaseGate(circuitName, "np.pi/2", targetQubit, controls);
            case "sdg" -> emitPhaseGate(circuitName, "-np.pi/2", targetQubit, controls);
            case "t" -> emitPhaseGate(circuitName, "np.pi/4", targetQubit, controls);
            case "tdg" -> emitPhaseGate(circuitName, "-np.pi/4", targetQubit, controls);
            case "sx" -> {
                if (numCtrls == 1) {
                    yield String.format("    %s.csx(qreg[%d], qreg[%d])\n", circuitName, controls.get(0), targetQubit);
                } else {
                    yield String.format("    %s.h(qreg[%d])\n    %s.mcp(np.pi/2, [%s], qreg[%d])\n    %s.h(qreg[%d])\n",
                            circuitName, targetQubit, circuitName, ctrlListStr, targetQubit, circuitName, targetQubit);
                }
            }
            case "sxdg" -> String.format("    %s.h(qreg[%d])\n    %s.mcp(-np.pi/2, [%s], qreg[%d])\n    %s.h(qreg[%d])\n",
                    circuitName, targetQubit, circuitName, ctrlListStr, targetQubit, circuitName, targetQubit);
            default -> String.format("    %s.%s(qreg[%d])\n", circuitName, mappedGate, targetQubit);
        };
    }

    private String emitPhaseGate(String circuitName, String angle, int targetQubit, List<Integer> controls) {
        if (controls.isEmpty()) {
            return String.format("    %s.p(%s, qreg[%d])\n", circuitName, angle, targetQubit);
        } else if (controls.size() == 1) {
            return String.format("    %s.cp(%s, qreg[%d], qreg[%d])\n", circuitName, angle, controls.get(0), targetQubit);
        } else {
            String ctrlListStr = controls.stream().map(c -> "qreg[" + c + "]").collect(Collectors.joining(", "));
            return String.format("    %s.mcp(%s, [%s], qreg[%d])\n", circuitName, angle, ctrlListStr, targetQubit);
        }
    }

    private String emitRotationGate(String circuitName, String rotName, String angle, int targetQubit, List<Integer> controls) {
        if (controls.isEmpty()) {
            return String.format("    %s.%s(%s, qreg[%d])\n", circuitName, rotName, angle, targetQubit);
        } else if (controls.size() == 1) {
            return String.format("    %s.c%s(%s, qreg[%d], qreg[%d])\n", circuitName, rotName, angle, controls.get(0), targetQubit);
        } else {
            String gateClass = switch (rotName) {
                case "rx" -> "RXGate";
                case "ry" -> "RYGate";
                default -> "RZGate";
            };
            String ctrlListStr = controls.stream().map(c -> "qreg[" + c + "]").collect(Collectors.joining(", "));
            return String.format("    from qiskit.circuit.library import %s\n    %s.append(%s(%s).control(%d), [%s, qreg[%d]])\n",
                    gateClass, circuitName, gateClass, angle, controls.size(), ctrlListStr, targetQubit);
        }
    }

    private String normalizeAngleExpr(String arg) {
        if (arg == null || arg.isBlank()) {
            return "0";
        }
        return arg.trim().replace("pi", "np.pi");
    }

    private boolean extractControls(JSONArray step, int qubitOffset, List<Integer> controlQubits, List<Boolean> controlValues) {
        for (int qubitIndex = 0; qubitIndex < step.length(); qubitIndex++) {
            Object gateObj = step.opt(qubitIndex);
            String gate = extractGateId(gateObj);
            if ("•".equals(gate)) {
                controlQubits.add(qubitOffset + qubitIndex);
                controlValues.add(true);
            } else if ("◦".equals(gate)) {
                controlQubits.add(qubitOffset + qubitIndex);
                controlValues.add(false);
            }
        }
        return !controlQubits.isEmpty();
    }

    private String mapGate(String gate) {
        return QISKIT_GATE_MAP.getOrDefault(gate, "x");
    }

    private String generateQsharpCode(String circuitName, JSONObject jsonData) {
        JSONArray steps = jsonData.optJSONArray("cols");
        if (steps == null) {
            steps = new JSONArray();
        }

        Map<String, JSONObject> customGatesMap = extractCustomGates(jsonData);
        int size = Math.max(1, calculateNumQubits(jsonData, steps, customGatesMap));

        StringBuilder code = new StringBuilder();
        code.append("namespace QuantumCircuits {\n")
            .append("    open Microsoft.Quantum.Intrinsic;\n")
            .append("    open Microsoft.Quantum.Canon;\n")
            .append(String.format("    operation %s() : Unit {\n", circuitName))
            .append(String.format("        using (qs = Qubit[%d]) {\n", size));

        for (int i = 0; i < steps.length(); i++) {
            JSONArray step = steps.optJSONArray(i);
            if (step != null) {
                code.append(generateQsharpStepCode(step));
            }
        }

        code.append("        }\n    }\n}\n");
        return code.toString();
    }

    private String generateQsharpStepCode(JSONArray step) {
        List<Integer> controlQubits = new ArrayList<>();
        List<Boolean> controlValues = new ArrayList<>();
        StringBuilder code = new StringBuilder();
        boolean controlled = extractControls(step, 0, controlQubits, controlValues);

        for (int qubitIndex = 0; qubitIndex < step.length(); qubitIndex++) {
            Object gateObj = step.opt(qubitIndex);
            String gate = extractGateId(gateObj);
            if (gate != null) {
                if (QSHARP_GATE_MAP.containsKey(gate)) {
                    String mappedQsharpGate = mapQsharpGate(gate);
                    if (!controlled) {
                        code.append(String.format("            %s(qs[%d]);\n", mappedQsharpGate, qubitIndex));
                    } else {
                        code.append(controlledQsharpGate(mappedQsharpGate, qubitIndex, controlQubits, controlValues));
                    }
                } else if ("Swap".equals(gate)) {
                    if (!controlQubits.isEmpty()) {
                        code.append(String.format("            SWAP(qs[%d], qs[%d]);\n", controlQubits.get(0), qubitIndex));
                    }
                }
            }
        }
        return code.toString();
    }

    private String controlledQsharpGate(
            String mappedQsharpGate,
            int targetQubit,
            List<Integer> controlQubits,
            List<Boolean> controlValues) {
        StringBuilder sb = new StringBuilder();

        for (int i = 0; i < controlQubits.size(); i++) {
            if (!Boolean.TRUE.equals(controlValues.get(i))) {
                sb.append(String.format("            X(qs[%d]);\n", controlQubits.get(i)));
            }
        }

        String ctrls = controlQubits.stream().map(c -> "qs[" + c + "]").collect(Collectors.joining(", "));
        sb.append(String.format("            Controlled %s([%s], qs[%d]);\n", mappedQsharpGate, ctrls, targetQubit));

        for (int i = 0; i < controlQubits.size(); i++) {
            if (!Boolean.TRUE.equals(controlValues.get(i))) {
                sb.append(String.format("            X(qs[%d]);\n", controlQubits.get(i)));
            }
        }

        return sb.toString();
    }

    private String mapQsharpGate(String gate) {
        return QSHARP_GATE_MAP.getOrDefault(gate, "X");
    }
}
