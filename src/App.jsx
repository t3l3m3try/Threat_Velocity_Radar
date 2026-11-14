import ThreatVelocityRadar from './components/ThreatVelocityRadar';
import { dataset } from './dataset';

function App() {
  return (
    <div className="radar-page">
      <ThreatVelocityRadar data={dataset} />
    </div>
  );
}

export default App;
