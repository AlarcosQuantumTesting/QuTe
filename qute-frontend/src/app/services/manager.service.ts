import { Injectable } from '@angular/core';
import { Subject, BehaviorSubject, Observable, tap } from 'rxjs';
import { shareReplay } from 'rxjs/operators';
import { Project } from '../model/Project';
import { QProgram } from '../model/QProgram';
import { QCircuit } from '../model/QCircuit';
import { ProjectNote } from '../model/ProjectNote';
import { TestSuite } from '../model/TestSuite';
import { Deterministic } from '../model/Deterministic';
import { Stochastic } from '../model/Stochastic';
import { Generator, Grenoble, Grover, Matrix, hydrateGenerator, isAutoTestableQuCoGenerator } from '../model/Generator';
import { ReperService } from './reper.service';
import * as localforage from 'localforage';


@Injectable({
  providedIn: 'root'
})
export class ManagerService {
  selectedProject?: Project;

  // List of all loaded projects
  projects: Project[] = [];
  private _projects = new BehaviorSubject<Project[]>([]);
  public projects$ = this._projects.asObservable();
  loadingProjects = false;
  private projectsCache$: Observable<Project[]> | null = null;
  private currentEmailForProjects: string | null = null;
  private quCoTypesByProjectId = new Map<string, string>();

  // Subject para notificar cuando se agrega un nuevo circuito
  private newCircuitSubject = new Subject<QProgram>();
  public newCircuit$ = this.newCircuitSubject.asObservable();

  // Subject para solicitar la apertura del modal de login desde cualquier componente (p. ej. Home)
  private loginModalRequestSubject = new Subject<void>();
  public loginModalRequest$ = this.loginModalRequestSubject.asObservable();

  requestLoginModal(): void {
    this.loginModalRequestSubject.next();
  }

  // Subject para notificar cuando se elimina un proyecto
  private projectDeletedSubject = new Subject<string>();
  public projectDeleted$ = this.projectDeletedSubject.asObservable();

  private _selectedProject = new BehaviorSubject<Project | null>(null);

  // BehaviorSubject para el estado de guardado del proyecto actual
  private _projectSavedState = new BehaviorSubject<boolean>(true);
  public projectSavedState$ = this._projectSavedState.asObservable();

  public selectedProject$ = this._selectedProject.asObservable();

  showHome: boolean = true
  showCircuit: boolean = false
  showSidebar: boolean = false
  sidebarExpanded: boolean = false
  inputQubits: string = ""
  outputQubits: string = ""
  qubitCount: number = 0
  qubits: number[] = []
  shots: number = 100

  toleratedError: number = 0.05
  generateWithAllInputs: boolean = false;

  showSaveButton: boolean = false;
  isProjectLoading: boolean = false;

  constructor(private reperService: ReperService) { }

  /**
   * Loads projects from the backend for the current user (by email).
   */
  loadProjects(email: string, forceRefresh = false): Observable<Project[]> {
    if (this.projectsCache$ && this.currentEmailForProjects === email && !forceRefresh) {
      return this.projectsCache$;
    }

    this.loadingProjects = true;
    this.currentEmailForProjects = email;

    // Fetch QuCo generator types in parallel from /qucoreper/getProjectsName
    this.reperService.getQuCoProjectsTypes(email).subscribe({
      next: (qucoList) => {
        if (Array.isArray(qucoList)) {
          qucoList.forEach(item => {
            if (item && item.id && item.type && item.type !== 'UNKNOWN') {
              this.quCoTypesByProjectId.set(String(item.id), String(item.type).toUpperCase());
            }
          });
          // Enrich already loaded sidebar/selected projects if generator wasn't hydrated yet
          this.projects.forEach(p => {
            if (p.id && !p.qProgram?.generator && this.quCoTypesByProjectId.has(p.id)) {
              p.qProgram.generator = hydrateGenerator({ type: this.quCoTypesByProjectId.get(p.id) });
            }
          });
          if (this.selectedProject?.id && !this.selectedProject.qProgram?.generator) {
            this.ensureGeneratorInferred(this.selectedProject);
          }
        }
      },
      error: () => { /* Ignore if qucoreper endpoint is unavailable */ }
    });

    this.projectsCache$ = this.reperService.getSidebarCircuits(email).pipe(
      tap(data => {
        this.projects = this.processSidebarProjectData(data);
        this._projects.next(this.projects);
        this.loadingProjects = false;
      }),
      shareReplay(1)
    );

    return this.projectsCache$;
  }

  /**
   * Gets a project by ID, loading it if necessary (though simplified for now, assumes loaded).
   * Typically called after loadProjects ensures data is there.
   */
  getProjectById(id: string): Project | undefined {
    return this.projects.find(p => p.id === id);
  }

  /**
   * Marca el proyecto actual como modificado (no guardado)
   * y emite el cambio de estado
   */
  markProjectAsModified(project?: Project): void {
    const targetProject = project || this.selectedProject;

    if (targetProject) {
      targetProject.markAsModified();

      // Only update UI if the modified project is the currently selected one
      if (this.selectedProject && this.selectedProject === targetProject) {
        this._projectSavedState.next(false);
        this.showSaveButton = true;
        this.cacheProjectLocally(targetProject);
      }
    }
  }

  /**
   * Marca el proyecto actual como guardado
   * y emite el cambio de estado
   */
  markProjectAsSaved(): void {
    if (this.selectedProject) {
      this.selectedProject.markAsSaved();
      this._projectSavedState.next(true);
      this.showSaveButton = false;
    }
  }

  notifyProjectDeleted(projectId: string): void {
    localforage.removeItem(`qute_project_${projectId}`).catch(e => console.warn("Error removing project cache", e));
    this.projects = this.projects.filter(p => p.id !== projectId);
    this._projects.next(this.projects);
    this.projectDeletedSubject.next(projectId);
  }

  /**
   * Obtiene el estado de guardado del proyecto actual
   */
  get isProjectSaved(): boolean {
    return this.selectedProject?.saved ?? true;
  }

  public cacheProjectLocally(project: Project): void {
    if (project && project.id) {
      localforage.setItem(`qute_project_${project.id}`, project).catch(e => {
        console.warn("Could not cache project to localForage", e);
      });
    }
  }

  /**
   * Loads locally cached projects from IndexedDB (localForage) when working in local/offline mode without QSauron login.
   */
  public async loadLocalProjects(): Promise<Project[]> {
    try {
      const keys = await localforage.keys();
      const projectKeys = keys.filter(k => k && k.startsWith('qute_project_'));
      const rawProjects: any[] = [];
      for (const key of projectKeys) {
        const item = await localforage.getItem<any>(key);
        if (item) {
          rawProjects.push(item);
        }
      }
      if (rawProjects.length > 0) {
        this.projects = this.processProjectData(rawProjects);
        this._projects.next(this.projects);
      }
      return this.projects;
    } catch (e) {
      console.warn("Error loading local projects from localForage", e);
      return [];
    }
  }

  async setselectedProject(circuit: Project) {
    // Si el proyecto viene del sidebar, no está "completo".
    // El modelo Project inicializa qProgram y testSuites con objetos vacíos.
    // La forma más segura de saber si es ligero es comprobar si textQuirkCode está vacío/indefinido
    // y si no hay testSuites reales.
    const isLightweight = circuit && circuit.id &&
      (!circuit.qProgram || !circuit.qProgram.qCircuit || !circuit.qProgram.qCircuit.textQuirkCode) &&
      (!circuit.testSuites || circuit.testSuites.length === 0);

    if (isLightweight) {
      this.isProjectLoading = true;
      const email = sessionStorage.getItem('email');

      // Cuando hay sesión activa con el servidor (UCLM / reper), priorizar SIEMPRE
      // la descarga desde el servidor para recibir cambios hechos en QuCo o QuMu.
      if (email) {
        this.reperService.getProject(email, circuit.id!).subscribe({
          next: (fullCircuitData) => {
            const fullyLoadedCircuitArr = this.processProjectData([fullCircuitData]);
            if (fullyLoadedCircuitArr.length > 0) {
              const loadedProject = fullyLoadedCircuitArr[0];
              this.cacheProjectLocally(loadedProject);

              const index = this.projects.findIndex(p => p.id === loadedProject.id);
              if (index !== -1) {
                this.projects[index] = loadedProject;
                this._projects.next(this.projects);
              }
              this._finalizeSetSelectedProject(loadedProject);
            }
            this.isProjectLoading = false;
          },
          error: async (err) => {
            console.error("Failed to lazy load project from backend, falling back to local cache", err);
            const cachedLoaded = await this._tryLoadProjectFromLocalCache(circuit);
            if (!cachedLoaded) {
              this._finalizeSetSelectedProject(circuit);
            }
            this.isProjectLoading = false;
          }
        });
        return;
      }

      // Modo sin sesión (offline): cargar desde localForage
      const cachedLoaded = await this._tryLoadProjectFromLocalCache(circuit);
      this.isProjectLoading = false;
      if (cachedLoaded) {
        return;
      }
    }

    // Si estaba completo (e.g. uno que acabamos de crear con setNewselectedProject o ya estaba parseado completo)
    this._finalizeSetSelectedProject(circuit);
  }

  private async _tryLoadProjectFromLocalCache(circuit: Project): Promise<boolean> {
    try {
      const cachedItem = await localforage.getItem<any>(`qute_project_${circuit.id}`);
      if (cachedItem) {
        const fullyLoadedCircuitArr = this.processProjectData([cachedItem]);
        if (fullyLoadedCircuitArr.length > 0) {
          const loadedProject = fullyLoadedCircuitArr[0];
          loadedProject.saved = circuit.saved;

          const index = this.projects.findIndex(p => p.id === loadedProject.id);
          if (index !== -1) {
            this.projects[index] = loadedProject;
            this._projects.next(this.projects);
          }
          this._finalizeSetSelectedProject(loadedProject);
          return true;
        }
      }
    } catch (e) {
      console.warn("Failed to reconstruct cached project from localForage", e);
    }
    return false;
  }

  private _finalizeSetSelectedProject(circuit: Project) {
    this.selectedProject = circuit
    this.qubitCount = this.selectedProject.getQubits()

    // Solo procesar qubits si hay código Quirk válido
    if (this.qubitCount > 0) {
      this.qubits = Array.from({ length: this.qubitCount }, (_, i) => i);

      // Generate default "all selected" strings
      let allInputQubits = "";
      let allOutputQubits = "";
      for (let i = 0; i < this.qubitCount; i++) {
        allInputQubits += i + ",";
        allOutputQubits += i + ",";
      }
      if (allInputQubits.endsWith(",")) allInputQubits = allInputQubits.substring(0, allInputQubits.length - 1);
      if (allOutputQubits.endsWith(",")) allOutputQubits = allOutputQubits.substring(0, allOutputQubits.length - 1);

      // Input Qubits Logic: Handle Array or String
      let currentInputQubits: any = this.selectedProject.qProgram.inputQubits;
      if (Array.isArray(currentInputQubits)) {
        currentInputQubits = currentInputQubits.join(',');
      }

      if (currentInputQubits && typeof currentInputQubits === 'string' && currentInputQubits.trim() !== '') {
        this.inputQubits = currentInputQubits as string;
        this.selectedProject.qProgram.inputQubits = currentInputQubits; // Ensure it's stored as string
      } else {
        // Default empty/undefined inputQubits (e.g. from QuCo Grenoble/Grover) to "0,1,2..."
        this.inputQubits = allInputQubits;
        this.selectedProject.qProgram.inputQubits = this.inputQubits;
      }

      // Output Qubits Logic: Handle Array or String
      let currentOutputQubits: any = this.selectedProject.qProgram.outputQubits;
      if (Array.isArray(currentOutputQubits)) {
        currentOutputQubits = currentOutputQubits.join(',');
      }

      if (currentOutputQubits && typeof currentOutputQubits === 'string' && currentOutputQubits.trim() !== '') {
        this.outputQubits = currentOutputQubits;
        this.selectedProject.qProgram.outputQubits = currentOutputQubits; // Ensure it's stored as string
      } else {
        this.outputQubits = allOutputQubits;
        this.selectedProject.qProgram.outputQubits = this.outputQubits;
      }

    } else {
      // Para circuitos sin código Quirk, inicializar valores por defecto
      this.qubits = []
      this.inputQubits = ""
      this.outputQubits = ""
      // Do not overwrite project properties here if they might exist? 
      // Assuming if qubitCount is 0/invalid, we probably just want safety defaults locally, 
      // but maybe we shouldn't touch project properties if we can avoid it.
      // However, the original code did overwrite.
      if (!this.selectedProject.qProgram.inputQubits) this.selectedProject.qProgram.inputQubits = "";
      if (!this.selectedProject.qProgram.outputQubits) this.selectedProject.qProgram.outputQubits = "";
    }

    // Emitir el estado de guardado del proyecto seleccionado
    this._projectSavedState.next(circuit.saved);
    this.showSaveButton = !circuit.saved;

    this.ensureGeneratorInferred(this.selectedProject);

    // Notificar a los suscriptores del cambio de circuito
    this._selectedProject.next(circuit);
  }

  setNewselectedProject(circuit: Project) {
    this.selectedProject = circuit

    const defaultQuirkObj = { cols: [["H"], ["•", "X"]] };
    const defaultQuirkText = JSON.stringify(defaultQuirkObj, null, 2);

    // Inicializar valores por defecto coherentes con el circuito inicial de 2 qubits
    this.qubitCount = 2
    this.qubits = [0, 1]
    this.inputQubits = "0,1"
    this.outputQubits = "0,1"

    if (this.selectedProject.qProgram) {
      this.selectedProject.qProgram.qubits = 2;
      this.selectedProject.qProgram.inputQubits = "0,1";
      this.selectedProject.qProgram.outputQubits = "0,1";
      this.selectedProject.qProgram.qCircuit = new QCircuit(
        this.selectedProject.qProgram.qCircuit?.id,
        defaultQuirkObj,
        defaultQuirkText
      );
    }

    if (sessionStorage.getItem('email')) {
      this.showSidebar = true
    }

    // Los proyectos nuevos no están guardados
    this._projectSavedState.next(false);
    this.showSaveButton = true;

    // Add to local projects list if not present
    if (!this.projects.some(p => p.id === circuit.id)) {
      this.projects = [...this.projects, circuit];
      this._projects.next(this.projects);
    }

    // Cache local initially
    this.cacheProjectLocally(circuit);

    // Notificar a los suscriptores del nuevo circuito seleccionado
    this._selectedProject.next(circuit);
  }

  getNumberOfInputQubits() {
    return this.inputQubits.split(",").length
  }

  // --- Global Confirmation Modal Management ---

  modalState = {
    isOpen: false,
    title: '',
    message: '',
    confirmText: 'Confirm',
    cancelText: 'Cancel',
    type: 'info' as 'info' | 'warning' | 'danger',
    onConfirm: () => { },
    onCancel: () => { }
  };

  openConfirmationModal(config: {
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    type?: 'info' | 'warning' | 'danger';
    onConfirm: () => void;
    onCancel?: () => void;
  }) {
    this.modalState = {
      isOpen: true,
      title: config.title,
      message: config.message,
      confirmText: config.confirmText || 'Confirm',
      cancelText: config.cancelText || 'Cancel',
      type: config.type || 'info',
      onConfirm: config.onConfirm,
      onCancel: config.onCancel || (() => { })
    };
  }

  closeConfirmationModal() {
    this.modalState.isOpen = false;
  }

  confirmModal() {
    if (this.modalState.onConfirm) {
      this.modalState.onConfirm();
    }
    this.closeConfirmationModal();
  }

  cancelModal() {
    if (this.modalState.onCancel) {
      this.modalState.onCancel();
    }
    this.closeConfirmationModal();
  }

  // --- Execution Status Notification ---

  notification = {
    message: '',
    type: 'loading' as 'loading' | 'success' | 'error',
    visible: false
  };

  private notificationTimeout: any;

  showNotification(message: string, type: 'loading' | 'success' | 'error', duration: number = 0): void {
    if (this.notificationTimeout) {
      clearTimeout(this.notificationTimeout);
    }


    this.notification = {
      message,
      type,
      visible: true
    };

    if (duration > 0) {
      this.notificationTimeout = setTimeout(() => {
        this.closeNotification();
      }, duration);
    }
  }

  closeNotification(): void {
    this.notification.visible = false;
  }

  // Legacy support for simple string binding if needed, or mapped to new system
  get executionStatus(): string | null {
    return this.notification.visible ? this.notification.message : null;
  }

  setExecutionStatus(message: string): void {
    this.showNotification(message, 'loading', 5000);
  }

  clearExecutionStatus(): void {
    this.closeNotification();
  }

  // Helper method to process loaded projects
  processProjectData(data: any[]): Project[] {
    return data.map((circuitData: any) => {
      // Deep mapping to classes
      const project = new Project(undefined, undefined, undefined, true);
      project.id = circuitData.id;
      project.name = circuitData.name;

      // QProgram (handle qProgram or QProgram casing)
      const rawProgram = circuitData.qProgram || circuitData.QProgram;
      if (rawProgram) {
        const qProgram = new QProgram();
        Object.assign(qProgram, rawProgram);

        // Normalize qCodes / qcodes / QCodes
        qProgram.qCodes = rawProgram.qCodes || rawProgram.qcodes || rawProgram.QCodes || [];

        // Hydrate QuCo Generator according to class diagram (Grenoble, Matrix, Grover, Genetic, Blocks, Editor)
        const rawGen = rawProgram.generator || rawProgram.Generator || circuitData.generator ||
          (circuitData.quCoDetails?.generatorType ? { type: circuitData.quCoDetails.generatorType } : null);
        qProgram.generator = hydrateGenerator(rawGen);

        // QCircuit
        const rawCircuit = rawProgram.qCircuit || rawProgram.quirkCircuit;
        if (rawCircuit) {
          const qCircuit = new QCircuit(
            rawCircuit.id,
            rawCircuit.quirkCode,
            rawCircuit.textQuirkCode,
            rawCircuit.qbits || rawProgram.qubits
          );
          qProgram.qCircuit = qCircuit;
        }
        project.qProgram = qProgram;
        this.ensureGeneratorInferred(project);
      }

      if (circuitData.projectNotes) {
        project.projectNotes = (circuitData.projectNotes || []).map((noteData: any) => {
          const note = new ProjectNote(
            noteData.title,
            noteData.text,
            noteData.type,
            noteData.id,
            new Date(noteData.timestamp)
          );
          return note;
        });
      }

      // TestSuites
      if (circuitData.testSuites) {
        project.testSuites = (circuitData.testSuites || []).map((testSuiteData: any) => {
          const testSuite = new TestSuite();
          testSuite.id = testSuiteData.id;
          testSuite.error_range = testSuiteData.error_range;

          // TestCases
          testSuite.testCases = (testSuiteData.testCases || []).map((testCaseData: any) => {
            let testCase: any = null;
            if (testCaseData.type === 'DETERMINISTIC') {
              testCase = new Deterministic();
              testCase.entryValues = testCaseData.entryValues;
              testCase.expectedValues = testCaseData.expectedValues;
            } else if (testCaseData.type === 'STOCHASTIC') {
              testCase = new Stochastic();
              testCase.entryValues = testCaseData.entryValues;
              testCase.probabilityDistribution = testCaseData.probabilityDistribution;
            }

            if (testCase) {
              testCase.id = testCaseData.id;
              testCase.entryIndexes = testCaseData.entryIndexes;
              testCase.outputIndexes = testCaseData.outputIndexes;
            }
            return testCase;
          }).filter((tc: any) => tc !== null);

          return testSuite;
        });
      }

      return project;
    });
  }

  // Simplified mapper for sidebar data to ensure missing relationships do not crash
  processSidebarProjectData(data: any[]): Project[] {
    return data.map((circuitData: any) => {
      // By using true for fromServer, we avoid prompting save on load
      const project = new Project(undefined, undefined, undefined, true);
      project.id = circuitData.id;
      project.name = circuitData.name;
      const gType = (circuitData.generatorType && circuitData.generatorType !== 'UNKNOWN')
        ? circuitData.generatorType
        : (project.id ? this.quCoTypesByProjectId.get(project.id) : null);
      if (gType && gType !== 'UNKNOWN') {
        project.qProgram.generator = hydrateGenerator({ type: gType });
      }
      return project;
    });
  }

  /**
   * Ensures that if a project was created in QuCo (e.g. Matrix, Grenoble, Grover)
   * and its generator metadata was either partially hydrated or omitted, we infer/enrich
   * its properties (including evaluating classical reversible QuCo Matrix circuits directly
   * from Quirk cols when positionValue is missing).
   */
  private ensureGeneratorInferred(project: Project): void {
    if (!project || !project.qProgram) return;
    const qp = project.qProgram;

    // 1. Check known type from /qucoreper/getProjectsName or Qiskit code markers
    if (!qp.generator) {
      let knownType = project.id ? this.quCoTypesByProjectId.get(project.id) : undefined;
      if (!knownType && Array.isArray(qp.qCodes)) {
        const codeText = qp.qCodes.map(c => c?.code || '').join('\n');
        if (codeText.includes('ALGORITHM = "Matrixes"') || codeText.includes("ALGORITHM = 'Matrixes'")) {
          knownType = 'MATRIX';
        }
      }
      if (!knownType && Array.isArray(qp.expressions)) {
        const hasMatrixExpr = qp.expressions.some((ex: any) => String(ex?.type || '').toLowerCase().includes('matrix'));
        if (hasMatrixExpr) knownType = 'MATRIX';
      }
      if (knownType) {
        qp.generator = hydrateGenerator({ type: knownType });
      }
    }

    // 2. If still no generator, check if the Quirk circuit has the signature of a QuCo Matrix circuit
    // (disjoint inputQubits & outputQubits and columns made of classical reversible gates X, •, ◦, …)
    const quirkObj = qp.qCircuit?.quirkCode;
    const cols: any[] = quirkObj?.cols || quirkObj?.circuit?.cols || [];
    if (!qp.generator && Array.isArray(cols) && cols.length > 0) {
      const hasEllipsisBarrier = cols.some(col => Array.isArray(col) && col.some(cell => cell === '…'));
      const isPureReversibleMatrix = cols.every(col =>
        Array.isArray(col) && col.every(cell =>
          cell === 1 || cell === '1' || cell === null || cell === undefined ||
          cell === 'X' || cell === '•' || cell === '◦' || cell === '…'
        )
      );
      if (isPureReversibleMatrix && (hasEllipsisBarrier || cols.length >= 1)) {
        qp.generator = new Matrix({ type: 'MATRIX', interestingRows: 0, positionValue: {} });
      }
    }

    // 3. If generator is MATRIX and positionValue is empty, compute positionValue directly from the Quirk circuit
    if (qp.generator && qp.generator.type === 'MATRIX') {
      const matrixGen = qp.generator as Matrix;
      if (!matrixGen.positionValue || Object.keys(matrixGen.positionValue).length === 0) {
        const totalQubits = qp.getQubits() || 2;
        const entryIndexes = this.resolveQubitIndexes(qp.inputQubits, totalQubits);
        const outputIndexes = this.resolveQubitIndexes(qp.outputQubits, totalQubits);
        const simulatedMap = this.simulateReversibleMatrixQuirk(cols, totalQubits, entryIndexes, outputIndexes);
        if (simulatedMap) {
          matrixGen.positionValue = simulatedMap.positionValue;
          matrixGen.interestingRows = simulatedMap.interestingRows;
        }
      }
    }
  }

  private simulateReversibleMatrixQuirk(
    cols: any[],
    totalQubits: number,
    entryIndexes: number[],
    outputIndexes: number[]
  ): { positionValue: { [key: string]: number }; interestingRows: number } | null {
    if (!Array.isArray(cols) || cols.length === 0 || entryIndexes.length === 0 || outputIndexes.length === 0) {
      return null;
    }
    const inCount = entryIndexes.length;
    const outCount = outputIndexes.length;
    const totalInputs = Math.pow(2, Math.min(inCount, 10));
    const positionValue: { [key: string]: number } = {};
    let interestingRows = 0;

    for (let row = 0; row < totalInputs; row++) {
      const state = new Array(Math.max(totalQubits, ...entryIndexes, ...outputIndexes) + 1).fill(0);
      const inBits = this.decimalToBits(row, inCount);
      for (let i = 0; i < inCount; i++) {
        state[entryIndexes[i]] = inBits[i];
      }

      for (const col of cols) {
        if (!Array.isArray(col)) continue;
        if (col.some(c => c === '…')) continue;

        let controlsSatisfied = true;
        for (let q = 0; q < col.length; q++) {
          if (col[q] === '•' && state[q] !== 1) {
            controlsSatisfied = false;
            break;
          }
          if (col[q] === '◦' && state[q] !== 0) {
            controlsSatisfied = false;
            break;
          }
        }

        if (controlsSatisfied) {
          for (let q = 0; q < col.length; q++) {
            if (col[q] === 'X') {
              state[q] = state[q] === 1 ? 0 : 1;
            }
          }
        }
      }

      let outDecimal = 0;
      for (let j = 0; j < outCount; j++) {
        const bit = state[outputIndexes[j]] === 1 ? 1 : 0;
        outDecimal = (outDecimal << 1) | bit;
      }
      if (outDecimal !== 0) {
        positionValue[String(row)] = outDecimal;
        interestingRows++;
      }
    }

    return { positionValue, interestingRows };
  }

  // --- QuCo Automatic TestSuite Generation (GRENOBLE, MATRIX, GROVER) ---

  hasSupportedQuCoGenerator(project?: Project | null): boolean {
    const target = project || this.selectedProject;
    return isAutoTestableQuCoGenerator(target?.qProgram?.generator);
  }

  getQuCoGeneratorType(project?: Project | null): string | null {
    const target = project || this.selectedProject;
    const gen = target?.qProgram?.generator;
    return isAutoTestableQuCoGenerator(gen) ? gen!.type : null;
  }

  private decimalToBits(value: number, bitCount: number): number[] {
    if (bitCount <= 0) return [];
    const safeVal = Math.max(0, Math.floor(Number(value) || 0));
    const bin = safeVal.toString(2).padStart(bitCount, '0');
    const slice = bin.length > bitCount ? bin.slice(bin.length - bitCount) : bin;
    return slice.split('').map(ch => (ch === '1' ? 1 : 0));
  }

  private resolveQubitIndexes(rawIndexes: any, totalQubits: number): number[] {
    if (Array.isArray(rawIndexes) && rawIndexes.length > 0) {
      return rawIndexes.map(n => Number(n)).filter(n => !isNaN(n));
    }
    if (typeof rawIndexes === 'string' && rawIndexes.trim() !== '') {
      const parsed = rawIndexes.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
      if (parsed.length > 0) return parsed;
    }
    const count = Math.max(1, totalQubits || 2);
    return Array.from({ length: count }, (_, i) => i);
  }

  /**
   * Generates a TestSuite automatically from the project's QuCo Generator properties
   * if the generator is of type MATRIX, GRENOBLE, or GROVER.
   * Ignores GENETIC, BLOCKS, and EDITOR.
   *
   * @param project Target project
   * @param targetSuiteIndex Optional existing suite index to overwrite; if omitted, appends a new suite (or replaces an empty first suite).
   * @returns The index of the generated TestSuite, or -1 if the generator is not supported.
   */
  generateTestSuiteFromQuCo(project: Project, targetSuiteIndex?: number): number {
    if (!project || !project.qProgram) return -1;
    this.ensureGeneratorInferred(project);
    const gen = project.qProgram.generator;
    if (!isAutoTestableQuCoGenerator(gen) || !gen) return -1;

    const totalQubits = project.qProgram.getQubits() || 2;
    const entryIndexes = this.resolveQubitIndexes(project.qProgram.inputQubits, totalQubits);
    const outputIndexes = this.resolveQubitIndexes(project.qProgram.outputQubits, totalQubits);

    // Ensure inputQubits and outputQubits strings are populated on qProgram
    project.qProgram.inputQubits = entryIndexes.join(',');
    project.qProgram.outputQubits = outputIndexes.join(',');

    const suite = new TestSuite();
    suite.id = crypto.randomUUID();
    suite.error_range = 5;
    suite.testCases = [];

    const inCount = Math.max(1, entryIndexes.length);
    const outCount = Math.max(1, outputIndexes.length);

    if (gen.type === 'MATRIX') {
      const matrixGen = gen as Matrix;
      const posVal = matrixGen.positionValue || {};
      const totalInputs = Math.pow(2, Math.min(inCount, 10));

      for (let row = 0; row < totalInputs; row++) {
        const rawOut = posVal[String(row)] !== undefined
          ? posVal[String(row)]
          : (posVal[row as any] !== undefined ? posVal[row as any] : 0);
        const det = new Deterministic();
        det.id = crypto.randomUUID();
        det.entryIndexes = [...entryIndexes];
        det.outputIndexes = [...outputIndexes];
        det.entryValues = this.decimalToBits(row, inCount);
        det.expectedValues = this.decimalToBits(Number(rawOut) || 0, outCount);
        suite.testCases.push(det);
      }
    } else if (gen.type === 'GRENOBLE') {
      const grenobleGen = gen as Grenoble;
      const posVal = grenobleGen.positionValue || {};
      const activeKeys = Object.keys(posVal)
        .filter(k => (Number(posVal[k]) || 0) > 0)
        .sort((a, b) => Number(a) - Number(b));

      const distObj: { [key: string]: number } = {};
      if (activeKeys.length > 0) {
        const totalFreq = activeKeys.reduce((acc, k) => acc + (Number(posVal[k]) || 0), 0);
        let sumPct = 0;
        let maxKey = activeKeys[0];
        let maxVal = -1;

        activeKeys.forEach(k => {
          const freq = Number(posVal[k]) || 0;
          const pct = totalFreq > 0 ? Math.round((freq / totalFreq) * 100) : 0;
          const bitsKey = `[${this.decimalToBits(Number(k), outCount).join(',')}]`;
          distObj[bitsKey] = pct;
          sumPct += pct;
          if (freq > maxVal) {
            maxVal = freq;
            maxKey = bitsKey;
          }
        });

        if (sumPct !== 100 && distObj[maxKey] !== undefined) {
          distObj[maxKey] = Math.max(0, Math.min(100, distObj[maxKey] + (100 - sumPct)));
        }
      } else {
        const defaultKey = `[${Array(outCount).fill(0).join(',')}]`;
        distObj[defaultKey] = 100;
      }

      const stoch = new Stochastic();
      stoch.id = crypto.randomUUID();
      stoch.entryIndexes = [...entryIndexes];
      stoch.outputIndexes = [...outputIndexes];
      stoch.entryValues = Array(inCount).fill(0);
      stoch.probabilityDistribution = distObj as any;
      suite.testCases.push(stoch);
    } else if (gen.type === 'GROVER') {
      const groverGen = gen as Grover;
      const truePositions = Array.isArray(groverGen.truePositions) ? groverGen.truePositions : [];
      const distObj: { [key: string]: number } = {};

      if (truePositions.length > 0) {
        const k = truePositions.length;
        const basePct = Math.floor(100 / k);
        let remainder = 100 - basePct * k;

        truePositions.forEach(pos => {
          const bitsKey = `[${this.decimalToBits(Number(pos), outCount).join(',')}]`;
          const extra = remainder > 0 ? 1 : 0;
          if (remainder > 0) remainder--;
          distObj[bitsKey] = basePct + extra;
        });
      } else {
        const defaultKey = `[${Array(outCount).fill(0).join(',')}]`;
        distObj[defaultKey] = 100;
      }

      const stoch = new Stochastic();
      stoch.id = crypto.randomUUID();
      stoch.entryIndexes = [...entryIndexes];
      stoch.outputIndexes = [...outputIndexes];
      stoch.entryValues = Array(inCount).fill(0);
      stoch.probabilityDistribution = distObj as any;
      suite.testCases.push(stoch);
    }

    if (!project.testSuites) {
      project.testSuites = [];
    }

    let finalIndex = targetSuiteIndex;
    if (finalIndex !== undefined && finalIndex >= 0 && finalIndex < project.testSuites.length) {
      project.testSuites[finalIndex] = suite;
    } else if (
      project.testSuites.length === 1 &&
      (!project.testSuites[0].testCases || project.testSuites[0].testCases.length === 0)
    ) {
      project.testSuites[0] = suite;
      finalIndex = 0;
    } else {
      project.testSuites.push(suite);
      finalIndex = project.testSuites.length - 1;
    }

    this.markProjectAsModified(project);
    return finalIndex;
  }

  clearProjects(): void {
    this.projects = [];
    this._projects.next(this.projects);
    this.selectedProject = undefined;
    this._selectedProject.next(null);
    this.qubitCount = 0;
    this.qubits = [];
    this.inputQubits = "";
    this.outputQubits = "";
    this.showSaveButton = false;
    this.currentEmailForProjects = null;
    this.projectsCache$ = null;
  }
}




