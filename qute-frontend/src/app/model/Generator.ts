export type GeneratorType = 'GRENOBLE' | 'MATRIX' | 'GROVER' | 'GENETIC' | 'BLOCKS' | 'EDITOR';

export abstract class Generator {
    id?: number;
    type: GeneratorType;

    protected constructor(type: GeneratorType, id?: number) {
        this.type = type;
        if (id !== undefined) {
            this.id = id;
        }
    }
}

export class Grenoble extends Generator {
    interestingRows: number = 0;
    physicalAngle: number = 0;
    parallel: boolean = false;
    splitted: boolean = false;
    positionValue: { [key: string]: number } = {};

    constructor(data?: any) {
        super('GRENOBLE', data?.id);
        if (data) {
            this.interestingRows = Number(data.interestingRows) || 0;
            this.physicalAngle = Number(data.physicalAngle) || 0;
            this.parallel = Boolean(data.parallel);
            this.splitted = Boolean(data.splitted);
            this.positionValue = data.positionValue || {};
        }
    }
}

export class Matrix extends Generator {
    interestingRows: number = 0;
    positionValue: { [key: string]: number } = {};

    constructor(data?: any) {
        super('MATRIX', data?.id);
        if (data) {
            this.interestingRows = Number(data.interestingRows) || 0;
            this.positionValue = data.positionValue || {};
        }
    }
}

export class Grover extends Generator {
    truePositions: number[] = [];

    constructor(data?: any) {
        super('GROVER', data?.id);
        if (data && Array.isArray(data.truePositions)) {
            this.truePositions = data.truePositions.map((p: any) => Number(p)).filter((n: number) => !isNaN(n));
        }
    }
}

export class Genetic extends Generator {
    hadamards?: boolean[];
    minColumns?: number;
    maxColumns?: number;
    initPopSize?: number;
    maxPopSize?: number;
    desiredError?: number;
    gates?: string[];

    constructor(data?: any) {
        super('GENETIC', data?.id);
        if (data) {
            Object.assign(this, data);
            this.type = 'GENETIC';
        }
    }
}

export class Blocks extends Generator {
    constructor(data?: any) {
        super('BLOCKS', data?.id);
        if (data) {
            Object.assign(this, data);
            this.type = 'BLOCKS';
        }
    }
}

export class Editor extends Generator {
    constructor(data?: any) {
        super('EDITOR', data?.id);
        if (data) {
            Object.assign(this, data);
            this.type = 'EDITOR';
        }
    }
}

export function hydrateGenerator(raw: any): Generator | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const rawType = String(raw.type || '').trim().toUpperCase();
    switch (rawType) {
        case 'GRENOBLE':
            return new Grenoble(raw);
        case 'MATRIX':
            return new Matrix(raw);
        case 'GROVER':
            return new Grover(raw);
        case 'GENETIC':
            return new Genetic(raw);
        case 'BLOCKS':
            return new Blocks(raw);
        case 'EDITOR':
            return new Editor(raw);
        default:
            // Fallback inference from fields if type discriminator is missing
            if (Array.isArray(raw.truePositions)) {
                return new Grover(raw);
            }
            if (raw.positionValue && raw.physicalAngle !== undefined) {
                return new Grenoble(raw);
            }
            if (raw.positionValue) {
                return new Matrix(raw);
            }
            return null;
    }
}

export function isAutoTestableQuCoGenerator(gen?: Generator | null): boolean {
    if (!gen || !gen.type) return false;
    const t = gen.type.toUpperCase();
    return t === 'GRENOBLE' || t === 'MATRIX' || t === 'GROVER';
}
