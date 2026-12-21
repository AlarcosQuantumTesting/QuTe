import { Component, OnInit, OnDestroy, HostListener } from '@angular/core';
import { Router, NavigationEnd } from '@angular/router';
import { Subscription } from 'rxjs';
import { filter } from 'rxjs/operators';
import { ManagerService } from '../services/manager.service';
import { Project } from '../model/Project';
import { TestSuite } from '../model/TestSuite';
import { UserService } from '../services/user.service';
import { ThemeService } from '../services/theme.service';
import { environment } from '../../environments/environment';

@Component({
  selector: 'app-side-bar',
  templateUrl: './side-bar.component.html',
  styleUrls: ['./side-bar.component.css']
})
export class SideBarComponent implements OnInit, OnDestroy {

  menuAbierto = false;
  mostrarInicio = true;
  loading = false;
  isCreatingProject = false;
  userMenuOpen = false;

  // In-app QSauron UCLM Login Modal state
  showLoginModal = false;
  loginEmail = '';
  loginPassword = '';
  login2FACode = '';
  requires2FA = false;
  isLoggingIn = false;
  loginError = '';

  /** Set of project IDs that are expanded in the tree */
  expandedProjects: Set<string> = new Set();

  private subs = new Subscription();

  constructor(
    private router: Router,
    private manager: ManagerService,
    private userService: UserService,
    private themeService: ThemeService
  ) { }

  ngOnInit(): void {
    this.manager.sidebarExpanded = this.menuAbierto;
    this.mostrarInicio = this.router.url === '/' || this.router.url === '/home';

    this.subs.add(
      this.router.events.pipe(
        filter(event => event instanceof NavigationEnd)
      ).subscribe(() => {
        this.mostrarInicio = this.router.url === '/' || this.router.url === '/home';
      })
    );

    // Verify session via cookie; if working offline/unauthenticated, load projects from local IndexedDB
    this.subs.add(
      this.userService.checkSession().subscribe(isAuthenticated => {
        if (isAuthenticated) {
          this.loadCircuitsFromService();
        } else {
          this.manager.loadLocalProjects();
        }
      })
    );

    this.subs.add(
      this.userService.login$.subscribe(() => {
        this.loadCircuitsFromService();
      })
    );

    // Auto-expand selected project when it changes
    this.subs.add(
      this.manager.selectedProject$.subscribe(project => {
        if (project && project.id) {
          this.expandedProjects.add(project.id);
        }
      })
    );

    // Listen for login modal requests (e.g. from Home button in local mode)
    this.subs.add(
      this.manager.loginModalRequest$.subscribe(() => {
        this.openLoginModal();
      })
    );
  }

  get circuits(): Project[] {
    return this.manager.projects;
  }

  // ---- Tree expand/collapse ----
  toggleProject(projectId: string): void {
    if (this.expandedProjects.has(projectId)) {
      this.expandedProjects.delete(projectId);
    } else {
      this.expandedProjects.add(projectId);
    }
  }

  isProjectExpanded(projectId: string): boolean {
    return this.expandedProjects.has(projectId);
  }

  // ---- Test Suites ----
  getTestSuites(project: Project): TestSuite[] {
    return project.testSuites && project.testSuites.length > 0 ? project.testSuites : [];
  }

  addTestSuite(circuit: Project): void {
    if (!circuit.testSuites) {
      circuit.testSuites = [];
    }
    const newSuite = new TestSuite();
    circuit.testSuites.push(newSuite);
    this.manager.markProjectAsModified(circuit);
    const newIndex = circuit.testSuites.length - 1;
    this.selectTestSuite(circuit, newIndex);
  }

  hasQuCoAutoGenerator(circuit: Project): boolean {
    return this.manager.hasSupportedQuCoGenerator(circuit);
  }

  async autoGenerateTestSuite(circuit: Project, event: Event): Promise<void> {
    event.stopPropagation();
    await this.manager.setselectedProject(circuit);
    const target = this.manager.selectedProject || circuit;
    const newIndex = this.manager.generateTestSuiteFromQuCo(target);
    if (newIndex >= 0) {
      this.manager.showNotification(
        `Test Suite ${newIndex + 1} generated automatically from QuCo (${this.manager.getQuCoGeneratorType(target)}).`,
        'success',
        3500
      );
      this.router.navigate(['/project', target.id, 'suite', newIndex]);
    }
  }

  removeTestSuite(circuit: Project, suiteIndex: number, event: Event): void {
    event.stopPropagation();
    if (!circuit.testSuites || circuit.testSuites.length <= suiteIndex) return;
    circuit.testSuites.splice(suiteIndex, 1);
    this.manager.markProjectAsModified(circuit);
    if (circuit.testSuites.length > 0) {
      const nextIdx = Math.min(suiteIndex, circuit.testSuites.length - 1);
      this.selectTestSuite(circuit, nextIdx);
    } else {
      this.selectProject(circuit);
    }
  }

  // ---- Navigation ----
  selectProject(circuit: Project): void {
    this.manager.setselectedProject(circuit);
    this.router.navigate(['/project', circuit.id]);
  }

  selectTestSuite(circuit: Project, suiteIndex: number): void {
    this.manager.setselectedProject(circuit);
    this.router.navigate(['/project', circuit.id, 'suite', suiteIndex]);
  }

  // ---- Route active checks ----
  isProjectRouteSelected(circuit: Project): boolean {
    return this.router.isActive(`/project/${circuit.id}`, {
      paths: 'exact',
      queryParams: 'ignored',
      fragment: 'ignored',
      matrixParams: 'ignored'
    });
  }

  isSuiteRouteSelected(circuit: Project, suiteIndex: number): boolean {
    return this.router.isActive(`/project/${circuit.id}/suite/${suiteIndex}`, {
      paths: 'exact',
      queryParams: 'ignored',
      fragment: 'ignored',
      matrixParams: 'ignored'
    });
  }

  toggleMenu() {
    this.menuAbierto = !this.menuAbierto;
    this.manager.sidebarExpanded = this.menuAbierto;
  }

  createNewCircuit() {
    if (this.isCreatingProject) return;
    this.isCreatingProject = true;

    setTimeout(() => {
      let circuit = new Project(crypto.randomUUID(), "Project " + (this.circuits.length + 1));
      this.manager.setNewselectedProject(circuit);
      this.isCreatingProject = false;
      if (circuit.id) {
        this.expandedProjects.add(circuit.id);
      }
      this.router.navigate(['/project', circuit.id]);
    }, 300);
  }

  goToHome() {
    this.router.navigate(['/']);
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
  }

  isLoggedIn(): boolean {
    return this.userService.isAuthenticated$.value;
  }

  refreshCircuits(): void {
    if (this.manager.selectedProject && !this.manager.selectedProject.saved) {
      this.manager.openConfirmationModal({
        title: 'Unsaved changes',
        message: 'You have unsaved changes in the current project. Are you sure you want to refresh? Local changes will be lost.',
        confirmText: 'Refresh',
        cancelText: 'Cancel',
        type: 'warning',
        onConfirm: () => {
          this.loadCircuitsFromService(true);
        }
      });
      return;
    }
    this.loadCircuitsFromService(true);
  }

  loadCircuitsFromService(forceRefresh = false): void {
    const email = sessionStorage.getItem('email');
    if (!email) return;

    this.loading = true;
    this.manager.loadProjects(email, forceRefresh).subscribe({
      next: () => {
        this.loading = false;
      },
      error: (error) => {
        console.error('Error loading projects:', error);
        this.loading = false;
      }
    });
  }

  toggleTheme(): void {
    this.themeService.toggleTheme();
  }

  logout(): void {
    this.userService.logout();
    this.router.navigate(['/']);
  }

  navigateToQSauron(): void {
    window.open(environment.loginUrl, '_blank');
  }

  openLoginModal(): void {
    this.userMenuOpen = false;
    this.loginError = '';
    this.requires2FA = false;
    this.login2FACode = '';
    this.showLoginModal = true;
  }

  closeLoginModal(): void {
    this.showLoginModal = false;
    this.loginError = '';
    this.isLoggingIn = false;
  }

  submitLogin(): void {
    if (!this.loginEmail.trim() || !this.loginPassword) {
      this.loginError = 'Please enter your QSauron email and password.';
      return;
    }
    this.isLoggingIn = true;
    this.loginError = '';

    if (this.requires2FA) {
      if (!this.login2FACode.trim()) {
        this.loginError = 'Please enter your 2FA verification code.';
        this.isLoggingIn = false;
        return;
      }
      this.userService.verify2FACode(this.loginEmail.trim(), this.login2FACode.trim()).subscribe({
        next: () => {
          this.isLoggingIn = false;
          this.showLoginModal = false;
          this.menuAbierto = true;
          this.manager.sidebarExpanded = true;
          this.loadCircuitsFromService(true);
        },
        error: () => {
          this.isLoggingIn = false;
          this.loginError = 'Invalid 2FA verification code.';
        }
      });
      return;
    }

    this.userService.login(this.loginEmail.trim(), this.loginPassword).subscribe({
      next: (res) => {
        this.isLoggingIn = false;
        const text = typeof res === 'string' ? res.trim() : '';
        if (text === '2fa' || text === '"2fa"') {
          this.requires2FA = true;
          return;
        }
        this.showLoginModal = false;
        this.menuAbierto = true;
        this.manager.sidebarExpanded = true;
        this.loadCircuitsFromService(true);
      },
      error: () => {
        this.isLoggingIn = false;
        this.loginError = 'Invalid credentials. Please check your QSauron email and password.';
      }
    });
  }

  toggleUserMenu(event: Event): void {
    event.stopPropagation();
    this.userMenuOpen = !this.userMenuOpen;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick() {
    if (this.userMenuOpen) {
      this.userMenuOpen = false;
    }
  }
}
