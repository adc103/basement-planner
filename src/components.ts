import { defineComponents } from '@iwsdk/core';
import { AppState } from './app-state-component.js';
import { DevStats } from './dev-stats-component.js';
import { LabState } from './lab/lab-state-component.js';

export default defineComponents([AppState, DevStats, LabState]);
