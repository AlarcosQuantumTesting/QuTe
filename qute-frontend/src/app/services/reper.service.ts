import { HttpClient } from '@angular/common/http';
import { Observable, tap } from 'rxjs';
import { Injectable } from '@angular/core';
import { Project } from '../model/Project';
import { UserProfile } from '../model/UserProfile';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class ReperService {

  constructor(private client: HttpClient) { }

  getCircuits(email: string) {
    return this.client.post<any>(`${environment.api.core}/projects/getAllByUser`, { email }, { withCredentials: true })
  }

  getSidebarCircuits(email: string) {
    return this.client.post<any>(`${environment.api.core}/projects/getAllByUserSummary`, { email }, { withCredentials: true })
  }

  getQuCoProjectsTypes(email: string) {
    return this.client.post<any[]>(`${environment.api.core}/qucoreper/getProjectsName`, { email }, { withCredentials: true })
  }

  getProject(email: string, projectId: string) {
    return this.client.post<any>(`${environment.api.core}/projects/getProject`, { email, projectId }, { withCredentials: true })
  }

  save(circuit: Project) {
    // Crear una copia del circuito para no modificar el original
    const circuitToSend: any = { ...circuit };

    // En QuTe modificamos y guardamos las testSuites.
    // Quitamos generator para evitar problemas de proxy de Hibernate (reper conserva el existente si viene null).
    if (circuitToSend.qProgram) {
      const calculatedQubits = typeof circuit.qProgram.getQubits === 'function'
        ? circuit.qProgram.getQubits()
        : (circuitToSend.qProgram.qubits || 0);
      circuitToSend.qProgram = {
        ...circuitToSend.qProgram,
        qubits: calculatedQubits,
        qcodes: circuitToSend.qProgram.qCodes || circuitToSend.qProgram.qcodes || []
      };
      if (circuitToSend.qProgram.qCircuit) {
        circuitToSend.qProgram.qCircuit = {
          ...circuitToSend.qProgram.qCircuit,
          qbits: calculatedQubits
        };
      }
      if (!circuitToSend.qProgram.generator || !circuitToSend.qProgram.generator.id || !circuitToSend.qProgram.generator.type) {
        delete (circuitToSend.qProgram as any).generator;
      }
    }

    // Limpiar propiedades exclusivas del frontend (como entryValues en Stochastic)
    // y regenerar UUIDs de TestSuite/TestCase para evitar colisiones de identidad (NonUniqueObjectException)
    // en el contexto de persistencia de Hibernate cuando ProjectService en reper reemplaza la colección.
    if (Array.isArray(circuitToSend.testSuites)) {
      circuitToSend.testSuites = circuitToSend.testSuites.map((ts: any) => {
        const newSuiteId = crypto.randomUUID();
        ts.id = newSuiteId;
        return {
          ...ts,
          id: newSuiteId,
          error_range: Math.round(Number(ts.error_range) || 0),
          testCases: Array.isArray(ts.testCases)
            ? ts.testCases.map((tc: any) => {
                const newCaseId = crypto.randomUUID();
                tc.id = newCaseId;
                const tcCopy = { ...tc, id: newCaseId };
                if (tcCopy.type === 'STOCHASTIC') {
                  delete tcCopy.entryValues;
                  delete tcCopy.probDistributionStr;
                  if (tcCopy.probabilityDistribution && typeof tcCopy.probabilityDistribution === 'object') {
                    const roundedDist: { [key: string]: number } = {};
                    Object.keys(tcCopy.probabilityDistribution).forEach(k => {
                      roundedDist[k] = Math.round(Number(tcCopy.probabilityDistribution[k]) || 0);
                    });
                    tcCopy.probabilityDistribution = roundedDist;
                  }
                }
                return tcCopy;
              })
            : []
        };
      });
    }

    // Enviar mutantCycles como null para que ProjectService en QSauron ignore este campo
    // y no elimine posibles mutantes generados en QuMu para este proyecto.
    circuitToSend.mutantCycles = null;

    return this.client.put<any>(`${environment.api.core}/projects/save`, {
      circuit: circuitToSend, user: {
        id: sessionStorage.getItem('email')
      }
    }, { withCredentials: true })
  }

  delete(projectId: string) {
    return this.client.post<any>(`${environment.api.core}/projects/delete`, { projectId, userId: sessionStorage.getItem('email')! }, { withCredentials: true })
  }

  getUser(): Observable<UserProfile | null> {
    return this.client.post<UserProfile | null>(`${environment.api.core}/users/getUser`, {}, {
      withCredentials: true
    }).pipe(
      tap(user => {
        if (user && user.email) {
          sessionStorage.setItem('email', user.email);
        } else {
          sessionStorage.removeItem('email');
        }
      })
    );
  }

  getProjects(token: string, id: string) {
    return this.client.post<any>(`${environment.api.core}/projects/getAllByUser`, { token, email: sessionStorage.getItem('email')!, id }, { withCredentials: true })
  }
}