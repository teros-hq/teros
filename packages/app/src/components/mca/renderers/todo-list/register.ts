import type { McaScreenRegistration } from '../../mca-screen'
import { TodoListToolCallRenderer } from '../TodoListRenderer'

/** @spec MCASCR-REQ-1 */
export const mcaScreen: McaScreenRegistration = {
  mcaId: 'mca.teros.todo-list',
  name: 'Tasks',
  toolNames: [],
  ToolCallRenderer: TodoListToolCallRenderer,
}
