import { Component, OnInit, OnDestroy } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, throwError, Observable, combineLatest } from 'rxjs';
import { tap } from 'rxjs';
import { ManagerService } from '../services/manager.service';
import { ReperService } from '../services/reper.service';
import { QuteExecutionService } from '../services/qute-execution.service';
import { ConverterService } from '../services/converter.service';
import { UserService } from '../services/user.service';
import { Project } from '../model/Project';
import { QCode } from '../model/QCode';
import { TestSuite } from '../model/TestSuite';
import { Deterministic } from '../model/Deterministic';
import { Stochastic } from '../model/Stochastic';

@Component({
  selector: 'app-test-suite',
  templateUrl: './test-suite.component.html',
  styleUrls: ['./test-suite.component.css']
})
export class TestSuiteComponent implements OnInit, OnDestroy {

  project: Project | null = null;
  suiteIndex: number = 0;

  // Test Suite fields
  readonly SUPPORTED_INPUT_STATES: string[] = ['0', '1'];
  shots: number = 1024;
  errorRange: number = 5.0;
  testCases: any[] = [];
  testSuiteType: 'DETERMINISTIC' | 'STOCHASTIC' | 'HYBRID' = 'DETERMINISTIC';
  stochasticInitValuesStr: string = '';

  // Qubit fields (loaded from project)
  inputQubitsStr: string = '';
  outputQubitsStr: string = '';
  inputQubitsIndicesList: number[] = [];
  outputQubitsIndicesList: number[] = [];

  // Results fields
  isRunningTests: boolean = false;
  deterministicVerdicts: any[] = [];
  stochasticResults: any[] = [];
  hybridResults: any[] = [];
  testRunSuccess: boolean = false;

  // Converter
  isConverting: boolean = false;
  quirkCodeText: string = '';
  circuitCode: string = '';

  activeSection: 'config' | 'results' = 'config';

  private subscription = new Subscription();
  private attemptedReloadForId: string | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    public manager: ManagerService,
    private reperService: ReperService,
    private quteExecution: QuteExecutionService,
    private converterService: ConverterService,
    private userService: UserService
  ) { }

  ngOnInit(): void {
    this.subscription.add(
      this.manager.selectedProject$.subscribe(proj => {
        if (proj) {
          this.project = proj;
          this.loadFromProject();
        }
      })
    );

    this.subscription.add(
      combineLatest([this.route.paramMap, this.manager.projects$]).subscribe(([params, projects]) => {
        const projectId = params.get('projectId');
        const suiteIndexParam = params.get('suiteIndex');
        this.suiteIndex = suiteIndexParam !== null ? (parseInt(suiteIndexParam, 10) || 0) : 0;

        if (!projectId) return;

        const found = projects.find(p => p.id === projectId);
        if (found) {
          this.attemptedReloadForId = null;
          if (this.manager.selectedProject !== found) {
            this.manager.setselectedProject(found);
          } else {
            this.loadFromProject();
          }
        } else {
          const email = sessionStorage.getItem('email');
          if (email && !this.manager.loadingProjects && this.attemptedReloadForId !== projectId) {
            this.attemptedReloadForId = projectId;
            this.subscription.add(this.manager.loadProjects(email, true).subscribe());
          }
        }
      })
    );
  }

  ngOnDestroy(): void {
    this.subscription.unsubscribe();
  }

  loadFromProject() {
    if (!this.project) return;

    const totalQubits = Math.max(1, this.project.qProgram?.getQubits?.() || 2);
    const defaultQubitsCsv = Array.from({ length: totalQubits }, (_, i) => i).join(',');

    const rawInputs = this.project.qProgram.inputQubits;
    const rawInputsStr = Array.isArray(rawInputs) ? rawInputs.join(',') : (rawInputs !== null && rawInputs !== undefined ? String(rawInputs) : '');
    this.inputQubitsStr = rawInputsStr.trim() !== '' ? rawInputsStr : defaultQubitsCsv;

    const rawOutputs = this.project.qProgram.outputQubits;
    const rawOutputsStr = Array.isArray(rawOutputs) ? rawOutputs.join(',') : (rawOutputs !== null && rawOutputs !== undefined ? String(rawOutputs) : '');
    this.outputQubitsStr = rawOutputsStr.trim() !== '' ? rawOutputsStr : defaultQubitsCsv;

    this.shots = this.project.qProgram.shots || 1024;

    const selectedInputs = (this.inputQubitsStr || '').split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    const selectedOutputs = (this.outputQubitsStr || '').split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    this.inputQubitsIndicesList = selectedInputs;
    this.outputQubitsIndicesList = selectedOutputs;

    // Load quirk code
    if (this.project.qProgram?.qCircuit?.textQuirkCode) {
      this.quirkCodeText = this.project.qProgram.qCircuit.textQuirkCode;
    } else if (this.project.qProgram?.qCircuit?.quirkCode) {
      try {
        const parsed = typeof this.project.qProgram.qCircuit.quirkCode === 'string'
          ? JSON.parse(this.project.qProgram.qCircuit.quirkCode)
          : this.project.qProgram.qCircuit.quirkCode;
        this.quirkCodeText = JSON.stringify(parsed, null, 2);
      } catch {
        this.quirkCodeText = '';
      }
    } else {
      const firstCode = this.project.qProgram?.qCodes?.[0]?.code;
      if (firstCode && firstCode.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(firstCode);
          this.quirkCodeText = JSON.stringify(parsed, null, 2);
          this.project.qProgram.qCircuit.quirkCode = parsed;
          this.project.qProgram.qCircuit.textQuirkCode = this.quirkCodeText;
        } catch {
          this.quirkCodeText = '';
        }
      } else {
        this.quirkCodeText = '';
      }
    }

    // Always convert fresh from quirkCodeText so custom gates/changes are never stale
    this.circuitCode = '';

    // Load TestSuite at suiteIndex
    if (this.project.testSuites && this.project.testSuites.length > this.suiteIndex) {
      const suite = this.project.testSuites[this.suiteIndex];
      this.errorRange = (suite.error_range !== undefined && suite.error_range !== null) ? suite.error_range : 5.0;

      if (suite.testCases && suite.testCases.length > 0) {
        const firstType = suite.testCases[0].type;
        const isHybridSaved = suite.testCases.some((tc: any) =>
          tc.type === 'HYBRID' ||
          (tc.type === 'STOCHASTIC' && tc.probabilityDistribution && Object.keys(tc.probabilityDistribution).some(k => k.includes('->')))
        );

        if (isHybridSaved) {
          this.testSuiteType = 'HYBRID';
          const hybridMap = new Map<string, { id: string; type: 'HYBRID'; input: string; outputs: any[] }>();

          suite.testCases.forEach((tc: any) => {
            const dist = tc.probabilityDistribution || {};
            const keys = Object.keys(dist);
            const fallbackInput = Array.isArray(tc.entryValues) && tc.entryValues.length > 0
              ? tc.entryValues.join(',')
              : Array(this.getInputQubitsCount()).fill('0').join(',');

            keys.forEach(k => {
              let inStr = fallbackInput;
              let outStr = k.replace(/\[/g, '').replace(/\]/g, '');
              if (k.includes('->')) {
                const [inPart, outPart] = k.split('->');
                inStr = inPart.replace(/\[/g, '').replace(/\]/g, '').trim();
                outStr = outPart.replace(/\[/g, '').replace(/\]/g, '').trim();
              }
              if (!hybridMap.has(inStr)) {
                hybridMap.set(inStr, {
                  id: tc.id || crypto.randomUUID(),
                  type: 'HYBRID',
                  input: inStr,
                  outputs: []
                });
              }
              hybridMap.get(inStr)!.outputs.push({
                id: crypto.randomUUID(),
                expected: outStr,
                probability: Number(dist[k]) || 0
              });
            });
          });

          this.testCases = Array.from(hybridMap.values());
          if (this.testCases.length === 0) {
            this.testCases = [{
              id: crypto.randomUUID(),
              type: 'HYBRID',
              input: Array(this.getInputQubitsCount()).fill('0').join(','),
              outputs: [{
                id: crypto.randomUUID(),
                expected: Array(this.getOutputQubitsCount()).fill('0').join(','),
                probability: 100
              }]
            }];
          }
        } else {
          this.testSuiteType = (firstType as 'DETERMINISTIC' | 'STOCHASTIC') || 'DETERMINISTIC';
          const loadedCases: any[] = [];
          suite.testCases.forEach((tc: any) => {
            if (tc.type === 'DETERMINISTIC') {
              loadedCases.push({
                id: tc.id || crypto.randomUUID(),
                type: 'DETERMINISTIC',
                input: Array.isArray(tc.entryValues) ? tc.entryValues.join(',') : '',
                expected: Array.isArray(tc.expectedValues) ? tc.expectedValues.join(',') : ''
              });
            } else {
              this.stochasticInitValuesStr = Array.isArray(tc.entryValues) && tc.entryValues.length > 0
                ? tc.entryValues.join(',')
                : Array(this.getInputQubitsCount()).fill('0').join(',');
              const dist = tc.probabilityDistribution || {};
              const keys = Object.keys(dist);
              keys.forEach(k => {
                const cleanKey = k.replace('[', '').replace(']', '');
                loadedCases.push({
                  id: crypto.randomUUID(),
                  type: 'STOCHASTIC',
                  expected: cleanKey,
                  probability: dist[k]
                });
              });
              if (keys.length === 0) {
                loadedCases.push({
                  id: crypto.randomUUID(),
                  type: 'STOCHASTIC',
                  expected: Array(this.getOutputQubitsCount()).fill('0').join(','),
                  probability: 0
                });
              }
            }
          });
          this.testCases = loadedCases;
        }
      } else {
        this.testCases = [];
        this.stochasticInitValuesStr = Array(this.getInputQubitsCount()).fill('0').join(',');
      }
    } else {
      this.testCases = [];
      this.errorRange = 5.0;
      this.testSuiteType = 'DETERMINISTIC';
      this.stochasticInitValuesStr = Array(this.getInputQubitsCount()).fill('0').join(',');
    }

    this.clearResults();
  }

  syncTestSuiteData(): void {
    if (!this.project) return;

    if (!this.project.testSuites) {
      this.project.testSuites = [];
    }

    const suite = new TestSuite();
    suite.id = (this.project.testSuites.length > this.suiteIndex) ? this.project.testSuites[this.suiteIndex].id : crypto.randomUUID();
    suite.error_range = this.errorRange;

    const entryIdxs = this.inputQubitsStr.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    const outputIdxs = this.outputQubitsStr.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));

    if (this.testSuiteType === 'DETERMINISTIC') {
      suite.testCases = this.testCases.map(tc => {
        const det = new Deterministic();
        det.id = tc.id || crypto.randomUUID();
        det.entryIndexes = entryIdxs;
        det.outputIndexes = outputIdxs;
        det.entryValues = this.getBitsArray(tc.input, entryIdxs.length);
        det.expectedValues = this.getBitsArray(tc.expected, outputIdxs.length);
        return det;
      });
    } else if (this.testSuiteType === 'STOCHASTIC') {
      const stoch = new Stochastic();
      stoch.id = (this.project.testSuites.length > this.suiteIndex && this.project.testSuites[this.suiteIndex].testCases?.length > 0)
        ? this.project.testSuites[this.suiteIndex].testCases[0].id : crypto.randomUUID();
      stoch.entryIndexes = entryIdxs;
      stoch.outputIndexes = outputIdxs;
      stoch.entryValues = this.getBitsArray(this.stochasticInitValuesStr, entryIdxs.length);
      const distObj: { [key: string]: number } = {};
      this.testCases.forEach(tc => {
        if (tc.expected !== undefined && tc.expected !== null) {
          const cleanExpected = this.getBitsArray(tc.expected, outputIdxs.length).join(',');
          distObj[`[${cleanExpected}]`] = tc.probability || 0;
        }
      });
      stoch.probabilityDistribution = distObj as any;
      suite.testCases = [stoch];
    } else if (this.testSuiteType === 'HYBRID') {
      // Persist each Hybrid input case as a Stochastic TestCase whose probabilityDistribution keys
      // encode "[inBits]->[outBits]" so reper/MySQL on the UCLM server stores it natively without schema errors.
      suite.testCases = this.testCases.map(tc => {
        const stoch = new Stochastic();
        stoch.id = tc.id || crypto.randomUUID();
        stoch.entryIndexes = entryIdxs;
        stoch.outputIndexes = outputIdxs;
        const inBits = this.getBitsArray(tc.input, entryIdxs.length);
        stoch.entryValues = inBits;
        const cleanInput = inBits.join(',');
        const distObj: { [key: string]: number } = {};
        (tc.outputs || []).forEach((outItem: any) => {
          if (outItem.expected !== undefined && outItem.expected !== null) {
            const cleanExpected = this.getBitsArray(outItem.expected, outputIdxs.length).join(',');
            distObj[`[${cleanInput}]->[${cleanExpected}]`] = Number(outItem.probability) || 0;
          }
        });
        stoch.probabilityDistribution = distObj as any;
        return stoch;
      });
    }

    while (this.project.testSuites.length <= this.suiteIndex) {
      this.project.testSuites.push(new TestSuite());
    }
    this.project.testSuites[this.suiteIndex] = suite;
  }

  private getNextUnusedBitString(bitCount: number, existingSet: Set<string>): string {
    const safeCount = Math.max(1, bitCount);
    const totalCombinations = Math.pow(2, Math.min(safeCount, 10));
    for (let mask = 0; mask < totalCombinations; mask++) {
      const candidateBits: number[] = [];
      for (let b = safeCount - 1; b >= 0; b--) {
        candidateBits.push((mask >> b) & 1);
      }
      const candidateStr = candidateBits.join(',');
      if (!existingSet.has(candidateStr)) {
        return candidateStr;
      }
    }
    return Array(safeCount).fill('0').join(',');
  }

  addTestCase() {
    if (this.testSuiteType === 'DETERMINISTIC') {
      const inCount = this.getInputQubitsCount();
      const existingInputs = new Set(
        this.testCases.map(tc => this.getBitsArray(tc.input, inCount).join(','))
      );
      this.testCases.push({
        id: crypto.randomUUID(),
        type: 'DETERMINISTIC',
        input: this.getNextUnusedBitString(inCount, existingInputs),
        expected: Array(this.getOutputQubitsCount()).fill('0').join(',')
      });
    } else if (this.testSuiteType === 'STOCHASTIC') {
      const outCount = this.getOutputQubitsCount();
      const existingExpected = new Set(
        this.testCases.map(tc => this.getBitsArray(tc.expected, outCount).join(','))
      );
      const nextExpected = this.getNextUnusedBitString(outCount, existingExpected);

      this.testCases.push({
        id: crypto.randomUUID(),
        type: 'STOCHASTIC',
        expected: nextExpected,
        probability: 0
      });
    } else if (this.testSuiteType === 'HYBRID') {
      const inCount = this.getInputQubitsCount();
      const outCount = this.getOutputQubitsCount();
      const existingInputs = new Set(
        this.testCases.map(tc => this.getBitsArray(tc.input, inCount).join(','))
      );
      const nextInput = this.getNextUnusedBitString(inCount, existingInputs);

      this.testCases.push({
        id: crypto.randomUUID(),
        type: 'HYBRID',
        input: nextInput,
        outputs: [{
          id: crypto.randomUUID(),
          expected: Array(outCount).fill('0').join(','),
          probability: 100
        }]
      });
    }
    this.syncTestSuiteData();
    this.manager.markProjectAsModified();
  }

  addHybridOutput(tc: any) {
    if (!tc) return;
    if (!Array.isArray(tc.outputs)) {
      tc.outputs = [];
    }
    const outCount = this.getOutputQubitsCount();
    const existingOutputs = new Set<string>(
      tc.outputs.map((o: any) => this.getBitsArray(o.expected, outCount).join(','))
    );
    const nextExpected = this.getNextUnusedBitString(outCount, existingOutputs);
    const currentSum = this.getHybridInputProbability(tc);
    const remainingProb = Math.max(0, Math.round((100 - currentSum) * 100) / 100);

    tc.outputs.push({
      id: crypto.randomUUID(),
      expected: nextExpected,
      probability: remainingProb
    });
    this.syncTestSuiteData();
    this.manager.markProjectAsModified();
  }

  removeHybridOutput(tc: any, outIndex: number) {
    if (!tc || !Array.isArray(tc.outputs)) return;
    tc.outputs.splice(outIndex, 1);
    if (tc.outputs.length === 0) {
      tc.outputs.push({
        id: crypto.randomUUID(),
        expected: Array(this.getOutputQubitsCount()).fill('0').join(','),
        probability: 0
      });
    }
    this.syncTestSuiteData();
    this.manager.markProjectAsModified();
  }

  toggleHybridOutputBit(outItem: any, bitIndex: number) {
    const count = this.getOutputQubitsCount();
    const bits = this.getBitsArray(outItem.expected, count);
    if (bitIndex >= 0 && bitIndex < bits.length) {
      bits[bitIndex] = bits[bitIndex] === 1 ? 0 : 1;
      outItem.expected = bits.join(',');
      this.syncTestSuiteData();
      this.manager.markProjectAsModified();
    }
  }

  removeTestCase(index: number) {
    this.testCases.splice(index, 1);
    this.syncTestSuiteData();
    this.manager.markProjectAsModified();
  }

  changeTestSuiteType(type: 'DETERMINISTIC' | 'STOCHASTIC' | 'HYBRID') {
    this.testSuiteType = type;
    this.clearResults();
    this.testCases = [];
    if (this.project?.testSuites?.[this.suiteIndex]) {
      this.project.testSuites[this.suiteIndex].testCases = [];
    }
    if (type === 'STOCHASTIC' && !this.stochasticInitValuesStr) {
      this.stochasticInitValuesStr = Array(this.getInputQubitsCount()).fill('0').join(',');
    }
    this.addTestCase();
  }

  onShotsChange() {
    if (!this.shots || this.shots < 1 || isNaN(this.shots)) {
      this.shots = 1024;
    } else {
      this.shots = Math.floor(this.shots);
    }
    if (this.project) {
      this.project.qProgram.shots = this.shots;
      this.manager.markProjectAsModified();
    }
  }

  onErrorRangeChange() {
    if (this.errorRange === null || this.errorRange === undefined || isNaN(this.errorRange) || this.errorRange < 0) {
      this.errorRange = 0;
    } else if (this.errorRange > 100) {
      this.errorRange = 100;
    }
    this.syncTestSuiteData();
    this.manager.markProjectAsModified();
  }

  onProbabilityChange() {
    this.syncTestSuiteData();
    this.manager.markProjectAsModified();
  }

  clearResults() {
    this.deterministicVerdicts = [];
    this.stochasticResults = [];
    this.hybridResults = [];
    this.testRunSuccess = false;
  }

  getConvertedCodeObservable(): Observable<{ code: string }> {
    if (!this.quirkCodeText) {
      return throwError(() => new Error('Quirk JSON code is empty. Please define the circuit in the Circuit & Editor tab first.'));
    }

    try {
      JSON.parse(this.quirkCodeText);
    } catch (e: any) {
      return throwError(() => new Error('Invalid Quirk JSON: ' + e.message));
    }

    if (this.circuitCode && this.circuitCode.includes('def create_cut_circuit')) {
      return new Observable(observer => {
        observer.next({ code: this.circuitCode });
        observer.complete();
      });
    }

    this.isConverting = true;
    return this.converterService.convert({
      quirkJson: this.quirkCodeText,
      language: 'qiskit'
    }).pipe(
      tap({
        next: (res) => {
          this.circuitCode = res.code;
          this.isConverting = false;
        },
        error: () => {
          this.isConverting = false;
        }
      })
    );
  }

  /** Syncs test suite data into the project model before saving/running */
  syncTestSuiteToProject(code: string): void {
    if (!this.project) return;
    const qCode = new QCode();
    qCode.platform = 'QuTe';
    qCode.code = code;
    const otherCodes = (this.project.qProgram.qCodes || []).filter(qc => qc && qc.platform !== 'QuTe');
    this.project.qProgram.qCodes = [...otherCodes, qCode];
    this.project.qProgram.shots = this.shots;

    this.syncTestSuiteData();
  }

  runTests() {
    if (this.testCases.length === 0) {
      this.manager.showNotification('The test suite is empty.', 'error', 3000);
      return;
    }

    const inputsPreview = this.inputQubitsStr.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    const outputsPreview = this.outputQubitsStr.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
    if (outputsPreview.length === 0) {
      this.manager.showNotification('Please select at least one Output Qubit in the Quantum Circuit Design tab.', 'error', 4000);
      return;
    }
    if (inputsPreview.length === 0 && (this.testSuiteType === 'DETERMINISTIC' || this.testSuiteType === 'HYBRID')) {
      this.manager.showNotification('Please select at least one Input Qubit in the Quantum Circuit Design tab.', 'error', 4000);
      return;
    }
    if (this.testSuiteType === 'STOCHASTIC' && this.getStochasticTotalProbability() > 100) {
      this.manager.showNotification('Total expected probability cannot exceed 100%.', 'error', 4000);
      return;
    }
    if (this.testSuiteType === 'HYBRID' && !this.isHybridAllInputsValid()) {
      this.manager.showNotification('Expected output probability sum for each individual input cannot exceed 100%.', 'error', 4000);
      return;
    }

    this.isRunningTests = true;
    this.clearResults();
    this.manager.showNotification('Running quantum tests...', 'loading');

    this.getConvertedCodeObservable().subscribe({
      next: (res) => {
        this.syncTestSuiteToProject(res.code);

        const inputs = this.inputQubitsStr.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));
        const outputs = this.outputQubitsStr.split(',').map(s => parseInt(s.trim())).filter(n => !isNaN(n));

        let testSuitePayload = '';
        if (this.testSuiteType === 'DETERMINISTIC') {
          const arrayRepr = this.testCases.map(tc => {
            const inpArr = this.getBitsArray(tc.input, inputs.length);
            const outArr = this.getBitsArray(tc.expected, outputs.length);
            return `[${JSON.stringify(inpArr)}, ${JSON.stringify(outArr)}]`;
          });
          testSuitePayload = `[${arrayRepr.join(', ')}]`;
        } else if (this.testSuiteType === 'STOCHASTIC') {
          const arrayRepr = this.testCases.map(tc => {
            const outArr = this.getBitsArray(tc.expected, outputs.length);
            const probVal = (tc.probability || 0) / 100.0;
            return `[${JSON.stringify(outArr)}, ${probVal}]`;
          });
          testSuitePayload = `[${arrayRepr.join(', ')}]`;
        } else if (this.testSuiteType === 'HYBRID') {
          const hybridRepr = this.testCases.map(tc => {
            const inpArr = this.getBitsArray(tc.input, inputs.length);
            const outs = (tc.outputs || []).map((o: any) => {
              const outArr = this.getBitsArray(o.expected, outputs.length);
              const probVal = (Number(o.probability) || 0) / 100.0;
              return [outArr, probVal];
            });
            return { input: inpArr, outputs: outs };
          });
          testSuitePayload = JSON.stringify(hybridRepr);
        }

        const safeShots = (this.shots && this.shots > 0) ? Math.floor(this.shots) : 1024;
        const stochInitValues = this.testSuiteType === 'STOCHASTIC'
          ? this.getBitsArray(this.stochasticInitValuesStr, inputs.length).map(String)
          : null;

        const request = {
          circuitCode: res.code,
          inputs,
          outputs,
          testSuite: testSuitePayload,
          shots: safeShots,
          initValues: stochInitValues
        };

        if (this.testSuiteType === 'DETERMINISTIC') {
          this.quteExecution.runDeterministic(request).subscribe({
            next: (runRes) => {
              this.deterministicVerdicts = runRes.verdicts;
              this.testRunSuccess = true;
              this.isRunningTests = false;
              this.activeSection = 'results';
              this.manager.showNotification('Tests completed.', 'success', 3000);
            },
            error: (err) => {
              console.error(err);
              this.manager.showNotification('Error executing tests: ' + (err.error ? err.error.error : err.message), 'error', 5000);
              this.isRunningTests = false;
            }
          });
        } else if (this.testSuiteType === 'STOCHASTIC') {
          const stochRequest = { ...request, errorRange: this.errorRange };
          this.quteExecution.runStochastic(stochRequest).subscribe({
            next: (runRes) => {
              this.stochasticResults = runRes.percentages;
              this.testRunSuccess = true;
              this.isRunningTests = false;
              this.activeSection = 'results';
              this.manager.showNotification('Tests completed.', 'success', 3000);
            },
            error: (err) => {
              console.error(err);
              this.manager.showNotification('Error executing tests: ' + (err.error ? err.error.error : err.message), 'error', 5000);
              this.isRunningTests = false;
            }
          });
        } else if (this.testSuiteType === 'HYBRID') {
          const hybridRequest = {
            circuitCode: res.code,
            inputs,
            outputs,
            testSuite: testSuitePayload,
            shots: safeShots,
            errorRange: this.errorRange
          };
          this.quteExecution.runHybrid(hybridRequest).subscribe({
            next: (runRes) => {
              this.hybridResults = runRes.results || [];
              this.testRunSuccess = true;
              this.isRunningTests = false;
              this.activeSection = 'results';
              this.manager.showNotification('Hybrid tests completed.', 'success', 3000);
            },
            error: (err) => {
              console.error(err);
              this.manager.showNotification('Error executing hybrid tests: ' + (err.error ? err.error.error : err.message), 'error', 5000);
              this.isRunningTests = false;
            }
          });
        }
      },
      error: (err) => {
        this.isRunningTests = false;
        this.manager.showNotification(err.message, 'error', 4000);
      }
    });
  }

  // --- Qubit helpers ---
  getInputQubitsCount(): number {
    if (!this.inputQubitsStr) return 0;
    return this.inputQubitsStr.split(',').map(s => s.trim()).filter(s => s !== '').length;
  }

  getOutputQubitsCount(): number {
    if (!this.outputQubitsStr) return 0;
    return this.outputQubitsStr.split(',').map(s => s.trim()).filter(s => s !== '').length;
  }

  getBitsArray(valStr: string, count: number): number[] {
    if (count <= 0) return [];
    const parts = (valStr || '').split(',').map(s => s.trim()).filter(s => s !== '');
    const arr: number[] = [];
    for (let i = 0; i < count; i++) {
      if (i < parts.length) {
        const val = parseInt(parts[i]);
        arr.push(isNaN(val) ? 0 : (val === 1 ? 1 : 0));
      } else {
        arr.push(0);
      }
    }
    return arr;
  }

  getInputStatesArray(valStr: string, count: number): string[] {
    if (count <= 0) return [];
    const parts = (valStr || '').split(',').map(s => s.trim().toLowerCase()).filter(s => s !== '');
    const arr: string[] = [];
    for (let i = 0; i < count; i++) {
      if (i < parts.length && this.SUPPORTED_INPUT_STATES.includes(parts[i])) {
        arr.push(parts[i]);
      } else {
        arr.push('0');
      }
    }
    return arr;
  }

  cycleInputState(tc: any, index: number) {
    const count = this.getInputQubitsCount();
    const states = this.getInputStatesArray(tc.input, count);
    if (index >= 0 && index < states.length) {
      const currentIdx = this.SUPPORTED_INPUT_STATES.indexOf(states[index]);
      states[index] = this.SUPPORTED_INPUT_STATES[(currentIdx + 1) % this.SUPPORTED_INPUT_STATES.length];
      tc.input = states.join(',');
      this.syncTestSuiteData();
      this.manager.markProjectAsModified();
    }
  }

  cycleStochasticInitState(index: number) {
    const count = this.getInputQubitsCount();
    const states = this.getInputStatesArray(this.stochasticInitValuesStr, count);
    if (index >= 0 && index < states.length) {
      const currentIdx = this.SUPPORTED_INPUT_STATES.indexOf(states[index]);
      states[index] = this.SUPPORTED_INPUT_STATES[(currentIdx + 1) % this.SUPPORTED_INPUT_STATES.length];
      this.stochasticInitValuesStr = states.join(',');
      this.syncTestSuiteData();
      this.manager.markProjectAsModified();
    }
  }

  toggleBit(tc: any, type: 'input' | 'expected', index: number) {
    if (type === 'input') {
      this.cycleInputState(tc, index);
      return;
    }
    const count = this.getOutputQubitsCount();
    const bits = this.getBitsArray(tc[type], count);
    if (index >= 0 && index < bits.length) {
      bits[index] = bits[index] === 1 ? 0 : 1;
      tc[type] = bits.join(',');
      this.syncTestSuiteData();
      this.manager.markProjectAsModified();
    }
  }

  getStochasticTotalProbability(): number {
    let total = 0;
    this.testCases.forEach(tc => {
      if (tc.type === 'STOCHASTIC') total += tc.probability || 0;
    });
    return Math.round(total * 100) / 100;
  }

  getHybridInputProbability(tc: any): number {
    if (!tc || !Array.isArray(tc.outputs)) return 0;
    let sum = 0;
    tc.outputs.forEach((o: any) => {
      sum += Number(o.probability) || 0;
    });
    return Math.round(sum * 100) / 100;
  }

  getHybridTotalProbability(): number {
    let total = 0;
    this.testCases.forEach(tc => {
      if (tc.type === 'HYBRID') {
        total += this.getHybridInputProbability(tc);
      }
    });
    return Math.round(total * 100) / 100;
  }

  getHybridMaxProbability(): number {
    return this.testCases.length * 100;
  }

  isHybridAllInputsValid(): boolean {
    if (this.testCases.length === 0) return false;
    return this.testCases.every(tc => this.getHybridInputProbability(tc) <= 100);
  }

  getHybridPassCount(): number {
    return this.hybridResults.filter(r => r.verdict).length;
  }

  getHybridPassRate(): number {
    if (this.hybridResults.length === 0) return 0;
    return Math.round((this.getHybridPassCount() / this.hybridResults.length) * 100);
  }

  hasQuCoAutoGenerator(): boolean {
    return this.manager.hasSupportedQuCoGenerator(this.project);
  }

  getQuCoGeneratorType(): string {
    return this.manager.getQuCoGeneratorType(this.project) || '';
  }

  autoFillFromQuCo() {
    if (!this.project) return;
    const idx = this.manager.generateTestSuiteFromQuCo(this.project, this.suiteIndex);
    if (idx >= 0) {
      this.loadFromProject();
      this.manager.showNotification(
        `Test cases automatically generated from QuCo (${this.getQuCoGeneratorType()}) generator.`,
        'success',
        3500
      );
    }
  }

  getDeterministicPassCount(): number {
    return this.deterministicVerdicts.filter(v => v.verdict).length;
  }

  getDeterministicPassRate(): number {
    if (this.deterministicVerdicts.length === 0) return 0;
    const count = this.getDeterministicPassCount();
    return Math.round((count / this.deterministicVerdicts.length) * 100);
  }

  isLoggedIn(): boolean {
    return this.userService.isAuthenticated$.value;
  }
}
