export class QCircuit {
    id: string = crypto.randomUUID();
    qbits: number = 0;
    quirkCode: any;
    textQuirkCode: string = "";


    mutableColumns: string = "-1,";
    mutableRows: string = "";


    constructor(id?: string, quirkCode?: any, textQuirkCode?: string, qbits?: number) {
        if (id) {
            this.id = id;
        }
        if (quirkCode) {
            if (typeof quirkCode === 'string') {
                this.textQuirkCode = quirkCode;
                try {
                    this.quirkCode = JSON.parse(quirkCode);
                } catch {
                    this.quirkCode = { cols: [] };
                }
            } else {
                this.quirkCode = quirkCode;
                this.textQuirkCode = textQuirkCode || JSON.stringify(quirkCode);
            }
        } else if (textQuirkCode) {
            this.textQuirkCode = textQuirkCode;
            try {
                this.quirkCode = JSON.parse(textQuirkCode);
            } catch {
                this.quirkCode = { cols: [] };
            }
        }

        const calculatedQbits = QCircuit.countQubitsFromQuirk(this.quirkCode);
        this.qbits = (qbits && qbits > calculatedQbits) ? qbits : calculatedQbits;

        if (this.quirkCode && this.quirkCode.cols && Array.isArray(this.quirkCode.cols)) {
            this.mutableColumns = this.calculateMutableColumns();
            this.mutableRows = this.calculateMutableRows();
        }
    }


    calculateMutableColumns(): string {
        if (!this.quirkCode) {
            return "";
        }
        let mutableColumns = "";
        for (let i = 0; i < this.quirkCode.cols.length; i++) {
            mutableColumns += i + ",";
        }
        if (mutableColumns.endsWith(",")) {
            mutableColumns = mutableColumns.substring(0, mutableColumns.length - 1);
        }
        return mutableColumns;
    }

    calculateMutableRows(): string {
        if (!this.quirkCode) {
            return "";
        }
        const numQubits = QCircuit.countQubitsFromQuirk(this.quirkCode);

        let mutableRows = "";
        for (let i = 0; i < numQubits; i++) {
            mutableRows += i + ",";
        }
        if (mutableRows.endsWith(",")) {
            mutableRows = mutableRows.substring(0, mutableRows.length - 1);
        }
        return mutableRows;
    }

    static countQubitsFromQuirk(quirk: any): number {
        if (!quirk) return 0;
        const root = quirk.cols ? quirk : (quirk.circuit?.cols ? quirk.circuit : (quirk.quirkCode?.cols ? quirk.quirkCode : quirk));
        if (!root || !Array.isArray(root.cols) || root.cols.length === 0) {
            return root?.qubits && typeof root.qubits === 'number' ? root.qubits : 0;
        }

        const customGatesMap: { [id: string]: any } = {};
        if (Array.isArray(root.gates)) {
            for (const g of root.gates) {
                if (g && typeof g.id === 'string') {
                    customGatesMap[g.id] = g;
                }
            }
        }

        const calculatedHeights: { [id: string]: number } = {};
        const calculating = new Set<string>();

        const getGateHeight = (cell: any): number => {
            if (cell === null || cell === undefined || cell === 1 || cell === '1') return 0;
            const id = typeof cell === 'string' ? cell : (typeof cell === 'object' && typeof cell.id === 'string' ? cell.id : null);
            if (!id) return 1;
            if (id.startsWith('~') && customGatesMap[id]) {
                return getCustomHeight(customGatesMap[id]);
            }
            return 1;
        };

        const getCustomHeight = (cg: any): number => {
            const id = cg.id || '';
            if (calculatedHeights[id] !== undefined) return calculatedHeights[id];
            if (calculating.has(id)) return 1;
            calculating.add(id);

            let height = 1;
            if (cg.matrix) {
                let numRows = 0;
                if (Array.isArray(cg.matrix)) {
                    numRows = cg.matrix.length;
                } else if (typeof cg.matrix === 'string') {
                    const matches = cg.matrix.match(/\{[^{}]*\}/g);
                    numRows = matches ? matches.length : 0;
                }
                if (numRows > 0) {
                    height = Math.max(1, Math.round(Math.log2(numRows)));
                }
            } else if (cg.circuit && Array.isArray(cg.circuit.cols)) {
                height = getColsMaxQubits(cg.circuit.cols);
            }

            calculating.delete(id);
            calculatedHeights[id] = height;
            return height;
        };

        const getColsMaxQubits = (cols: any[]): number => {
            let maxQ = 0;
            for (const col of cols) {
                if (Array.isArray(col)) {
                    for (let i = 0; i < col.length; i++) {
                        const h = getGateHeight(col[i]);
                        if (h > 0 && i + h > maxQ) {
                            maxQ = i + h;
                        }
                    }
                }
            }
            return Math.max(1, maxQ);
        };

        let maxQubits = getColsMaxQubits(root.cols);
        if (typeof root.qubits === 'number' && root.qubits > maxQubits) {
            maxQubits = root.qubits;
        }
        return maxQubits;
    }




}