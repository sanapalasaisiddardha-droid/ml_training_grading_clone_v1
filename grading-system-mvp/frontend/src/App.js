import React from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import TestSelection from './pages/TestSelection';
import GradingDashboard from './pages/GradingDashboard';
import CreateTest from './pages/CreateTest';
import UploadAnswers from './pages/UploadAnswers';
import TestResults from './pages/TestResults';
import ResultsManagement from './pages/ResultsManagement';
import AnswerKeyMarker from './pages/AnswerKeyMarker';
import PrecisionMetrics from './pages/PrecisionMetrics';
import './App.css';

function App() {
  return (
    <Router>
      <div className="App">
        <Routes>
          {/* Grading page - no sidebar */}
          <Route path="/grade/:testId/:questionNumber" element={<GradingDashboard />} />

          {/* Answer Key Marker - no sidebar (full screen for marking) */}
          <Route path="/answer-key" element={<AnswerKeyMarker />} />

          {/* All other pages - with sidebar layout */}
          <Route path="/" element={<Layout><Dashboard /></Layout>} />
          <Route path="/exam-management" element={<Layout><TestSelection /></Layout>} />
          <Route path="/create-test" element={<Layout><CreateTest /></Layout>} />
          <Route path="/upload-answers" element={<Layout><UploadAnswers /></Layout>} />
          <Route path="/results-management" element={<Layout><ResultsManagement /></Layout>} />
          <Route path="/results/:testId" element={<Layout><TestResults /></Layout>} />
          <Route path="/precision-metrics" element={<Layout><PrecisionMetrics /></Layout>} />
        </Routes>
      </div>
    </Router>
  );
}

export default App;
