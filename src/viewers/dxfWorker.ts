/**
 * Скрипт Web Worker'а для dxf-viewer: парсинг и подготовка геометрии
 * выполняются в отдельном потоке, интерфейс не подвисает на больших файлах.
 */
import { DxfViewer } from 'dxf-viewer';

DxfViewer.SetupWorker();
