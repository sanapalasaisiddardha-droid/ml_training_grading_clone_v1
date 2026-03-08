import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { gradingAPI } from '../services/api';
import Modal from '../components/Modal';
import Toast from '../components/Toast';
import {
  HiPlus, HiTrash, HiUpload, HiChartBar,
  HiClipboardList, HiCalendar, HiDocumentText,
  HiArrowLeft, HiBookOpen, HiAcademicCap, HiSearch, HiX,
  HiEye, HiPencil, HiFilter, HiSortDescending, HiSortAscending
} from 'react-icons/hi';
import './TestSelection.css';

const EXAM_TYPES = [
  'Rigour Weekly Test', 'Chapter Test', 'Periodic Test',
  'Endline Assessment', 'Baseline Assessment', 'Competitive Exam',
  'Activity Test', 'Summative Assessment',
];

const STATUS_OPTIONS = [
  'Scheduled', 'Marks Entry Pending', 'Submitted', 'Approved', 'Published',
];

// Custom searchable dropdown
const FilterDropdown = ({ label, options, value, onChange, searchable = true }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const ref = useRef(null);

  useEffect(() => {
    const handleClick = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const filtered = query
    ? options.filter(o => o.toLowerCase().includes(query.toLowerCase()))
    : options;

  return (
    <div className="em-dropdown" ref={ref}>
      <div
        className={`em-dropdown-trigger ${open ? 'open' : ''} ${value ? 'has-value' : ''}`}
        onClick={() => setOpen(!open)}
      >
        {searchable && open ? (
          <input
            className="em-dropdown-search"
            placeholder={label}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            autoFocus
          />
        ) : (
          <span className={value ? 'em-dropdown-value' : 'em-dropdown-placeholder'}>
            {value || label}
          </span>
        )}
        {value ? (
          <button className="em-dropdown-clear" onClick={(e) => { e.stopPropagation(); onChange(''); setQuery(''); }}>
            <HiX />
          </button>
        ) : (
          <HiSearch className="em-dropdown-icon" />
        )}
      </div>
      {open && (
        <div className="em-dropdown-menu">
          {filtered.map(option => (
            <div
              key={option}
              className={`em-dropdown-item ${value === option ? 'active' : ''}`}
              onClick={() => { onChange(option); setOpen(false); setQuery(''); }}
            >
              {option}
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="em-dropdown-empty">No matches</div>
          )}
        </div>
      )}
    </div>
  );
};

const TestSelection = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [tests, setTests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [toast, setToast] = useState(null);

  // View state
  const [selectedTest, setSelectedTest] = useState(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterGrade, setFilterGrade] = useState('');
  const [filterSubject, setFilterSubject] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [dateStart, setDateStart] = useState('');
  const [dateEnd, setDateEnd] = useState('');
  const [sortField, setSortField] = useState('test_date');
  const [sortDir, setSortDir] = useState('desc');

  useEffect(() => { loadTests(); }, []);

  useEffect(() => {
    if (location.state?.returnToTestId && tests.length > 0) {
      const found = tests.find(t => t.test_id === location.state.returnToTestId);
      if (found) setSelectedTest(found);
    }
  }, [location.state, tests]);

  const loadTests = async () => {
    try {
      const data = await gradingAPI.getTests();
      setTests(data.results || data);
    } catch (err) {
      console.error('Failed to load tests:', err);
    } finally {
      setLoading(false);
    }
  };

  // Derived filter options from data
  const gradeOptions = useMemo(() => [...new Set(tests.map(t => t.grade).filter(Boolean))].sort(), [tests]);
  const subjectOptions = useMemo(() => [...new Set(tests.map(t => t.subject).filter(Boolean))].sort(), [tests]);

  // Filtered + sorted tests
  const filteredTests = useMemo(() => {
    let result = [...tests];
    const q = searchQuery.toLowerCase().trim();
    if (q) result = result.filter(t => t.test_name.toLowerCase().includes(q));
    if (filterGrade) result = result.filter(t => t.grade === filterGrade);
    if (filterSubject) result = result.filter(t => t.subject === filterSubject);
    if (filterType) result = result.filter(t => t.exam_type === filterType);
    if (filterStatus) result = result.filter(t => t.status === filterStatus);
    if (dateStart) result = result.filter(t => t.test_date >= dateStart);
    if (dateEnd) result = result.filter(t => t.test_date <= dateEnd);

    result.sort((a, b) => {
      let aVal = a[sortField] || '';
      let bVal = b[sortField] || '';
      if (sortField === 'test_date') {
        aVal = aVal || '0000-00-00';
        bVal = bVal || '0000-00-00';
      }
      if (typeof aVal === 'string') aVal = aVal.toLowerCase();
      if (typeof bVal === 'string') bVal = bVal.toLowerCase();
      if (aVal < bVal) return sortDir === 'asc' ? -1 : 1;
      if (aVal > bVal) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    return result;
  }, [tests, searchQuery, filterGrade, filterSubject, filterType, filterStatus, dateStart, dateEnd, sortField, sortDir]);

  const hasFilters = searchQuery || filterGrade || filterSubject || filterType || filterStatus || dateStart || dateEnd;

  const clearFilters = () => {
    setSearchQuery('');
    setFilterGrade('');
    setFilterSubject('');
    setFilterType('');
    setFilterStatus('');
    setDateStart('');
    setDateEnd('');
  };

  const handleSort = (field) => {
    if (sortField === field) {
      setSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const handleDeleteTest = (e, testId, testName) => {
    e.stopPropagation();
    setDeleteTarget({ testId, testName });
    setModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await gradingAPI.deleteTest(deleteTarget.testId);
      setTests(prev => prev.filter(t => t.test_id !== deleteTarget.testId));
      setModalOpen(false);
      setDeleteTarget(null);
      setToast({ message: 'Test deleted successfully!', type: 'success' });
      if (selectedTest?.test_id === deleteTarget.testId) setSelectedTest(null);
    } catch (err) {
      console.error('Failed to delete test:', err);
      setModalOpen(false);
      setDeleteTarget(null);
      setToast({ message: 'Failed to delete test.', type: 'error' });
    }
  };

  const handleStartGrading = (testId, questionNumber) => {
    navigate(`/grade/${testId}/${questionNumber}`, { state: { returnToTestId: testId } });
  };

  // Test Detail View (kept from original)
  const TestDetailView = () => {
    if (!selectedTest) return null;
    return (
      <div className="ts-detail-grid">
        <div className="ts-detail-main">
          <div className="ts-card">
            <div className="ts-card-header">
              <HiClipboardList className="ts-card-icon" />
              <h2>Select Question to Grade</h2>
              <span className="ts-card-badge">{selectedTest.total_questions} total</span>
            </div>
            <div className="ts-questions-grid">
              {Array.from({ length: selectedTest.total_questions }, (_, i) => i + 1).map((qNum) => (
                <button key={qNum} className="ts-question-btn" onClick={() => handleStartGrading(selectedTest.test_id, qNum)}>
                  <span className="ts-q-num">Q{qNum}</span>
                  <span className="ts-q-label">Grade</span>
                </button>
              ))}
            </div>
          </div>
          <div className="ts-detail-actions">
            <button className="ts-action-btn ts-action-upload" onClick={() => navigate(`/upload-answers?testId=${selectedTest.test_id}`)}>
              <HiUpload /> Upload Answers
            </button>
            <button className="ts-action-btn ts-action-results" onClick={() => navigate(`/results/${selectedTest.test_id}`)}>
              <HiChartBar /> View Results
            </button>
          </div>
        </div>
        <div className="ts-detail-sidebar">
          <div className="ts-info-card ts-sticky">
            <h3>Test Details</h3>
            <div className="ts-info-item"><HiDocumentText /><div><span className="ts-info-label">Test Name</span><span className="ts-info-value">{selectedTest.test_name}</span></div></div>
            {selectedTest.subject && <div className="ts-info-item"><HiBookOpen /><div><span className="ts-info-label">Subject</span><span className="ts-info-value">{selectedTest.subject}</span></div></div>}
            <div className="ts-info-item"><HiAcademicCap /><div><span className="ts-info-label">Grade / Class</span><span className="ts-info-value">{selectedTest.grade}</span></div></div>
            <div className="ts-info-item"><HiCalendar /><div><span className="ts-info-label">Date</span><span className="ts-info-value">{selectedTest.test_date}</span></div></div>
            <div className="ts-info-divider" />
            <div className="ts-info-stats">
              <div className="ts-stat"><span className="ts-stat-num">{selectedTest.total_questions}</span><span className="ts-stat-label">Questions</span></div>
              <div className="ts-stat"><span className="ts-stat-num">{selectedTest.student_count || 0}</span><span className="ts-stat-label">Students</span></div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  if (loading) {
    return (
      <div className="em-page">
        <div className="em-loading"><div className="em-spinner" /><p>Loading exams...</p></div>
      </div>
    );
  }

  // If a test is selected, show detail view
  if (selectedTest) {
    return (
      <>
        {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
        <Modal isOpen={modalOpen} onClose={() => { setModalOpen(false); setDeleteTarget(null); }} onConfirm={confirmDelete} title="Delete Test" message={deleteTarget ? `Delete "${deleteTarget.testName}"? This cannot be undone.` : ''} type="confirm" />
        <div className="em-page">
          <div className="em-header">
            <button className="em-back" onClick={() => setSelectedTest(null)}>
              <HiArrowLeft /> <span>Back to Exams</span>
            </button>
            <div className="em-header-title">
              <h1>{selectedTest.test_name}</h1>
              <p>{selectedTest.grade} — {selectedTest.subject || 'No subject'}</p>
            </div>
            <div />
          </div>
          <div className="ts-content">
            <TestDetailView />
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
      <Modal isOpen={modalOpen} onClose={() => { setModalOpen(false); setDeleteTarget(null); }} onConfirm={confirmDelete} title="Delete Test" message={deleteTarget ? `Delete "${deleteTarget.testName}"? This cannot be undone.` : ''} type="confirm" />

      <div className="em-page">
        {/* Header */}
        <div className="em-header">
          <div className="em-header-left">
            <HiCalendar className="em-header-icon" />
            <h1>Exam Management</h1>
          </div>
          <button className="em-btn-new" onClick={() => navigate('/create-test')}>
            <HiPlus /> Schedule New Exam
          </button>
        </div>

        <div className="em-content">
          {/* Filters */}
          <div className="em-filters-card">
            <div className="em-filters-row">
              <div className="em-search">
                <HiSearch className="em-search-icon" />
                <input
                  type="text"
                  placeholder="Search by exam name..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button className="em-search-clear" onClick={() => setSearchQuery('')}><HiX /></button>
                )}
              </div>
              <FilterDropdown label="Grade" options={gradeOptions} value={filterGrade} onChange={setFilterGrade} />
              <FilterDropdown label="Select Subject" options={subjectOptions} value={filterSubject} onChange={setFilterSubject} />
              <FilterDropdown label="Exam Type" options={EXAM_TYPES} value={filterType} onChange={setFilterType} />
              <FilterDropdown label="Status" options={STATUS_OPTIONS} value={filterStatus} onChange={setFilterStatus} searchable={false} />
            </div>
            <div className="em-filters-row2">
              <div className="em-date-range">
                <input type="date" value={dateStart} onChange={(e) => setDateStart(e.target.value)} placeholder="Start date" />
                <span className="em-date-arrow">→</span>
                <input type="date" value={dateEnd} onChange={(e) => setDateEnd(e.target.value)} placeholder="End date" />
              </div>
              {hasFilters && (
                <button className="em-btn-clear" onClick={clearFilters}>
                  <HiFilter /> Clear
                </button>
              )}
            </div>
          </div>

          {/* Table */}
          <div className="em-table-card">
            <table className="em-table">
              <thead>
                <tr>
                  <th className="em-th-name">Exam Name</th>
                  <th>Grade</th>
                  <th>Subject</th>
                  <th>Type</th>
                  <th className="em-th-sortable" onClick={() => handleSort('test_date')}>
                    Date
                    {sortField === 'test_date' && (
                      sortDir === 'asc' ? <HiSortAscending /> : <HiSortDescending />
                    )}
                  </th>
                  <th>Max Marks</th>
                  <th>Duration</th>
                  <th>Status</th>
                  <th className="em-th-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredTests.length === 0 ? (
                  <tr>
                    <td colSpan="9" className="em-empty-row">
                      {hasFilters ? 'No exams match your filters.' : 'No exams yet. Click "Schedule New Exam" to create one.'}
                    </td>
                  </tr>
                ) : (
                  filteredTests.map(test => (
                    <tr key={test.test_id} className="em-row" onClick={() => setSelectedTest(test)}>
                      <td className="em-cell-name">{test.test_name}</td>
                      <td>{test.grade || '-'}</td>
                      <td>{test.subject || '-'}</td>
                      <td>
                        {test.exam_type ? (
                          <span className="em-type-badge">{test.exam_type}</span>
                        ) : (
                          <span className="em-type-badge em-type-na">N/A</span>
                        )}
                      </td>
                      <td>{test.test_date || '-'}</td>
                      <td>{test.max_marks_total > 0 ? test.max_marks_total : '-'}</td>
                      <td>{test.duration || '-'}</td>
                      <td>
                        {test.status && test.status !== 'Scheduled' ? (
                          <span className={`em-status-badge em-status-${test.status.toLowerCase().replace(/\s+/g, '-')}`}>{test.status}</span>
                        ) : (
                          <span className="em-status-dash">—</span>
                        )}
                      </td>
                      <td className="em-cell-actions" onClick={(e) => e.stopPropagation()}>
                        <button className="em-action-btn em-action-view" title="View" onClick={() => setSelectedTest(test)}>
                          <HiEye />
                        </button>
                        <button className="em-action-btn em-action-edit" title="Edit" onClick={() => navigate(`/results/${test.test_id}`)}>
                          <HiPencil />
                        </button>
                        <button className="em-action-btn em-action-delete" title="Delete" onClick={(e) => handleDeleteTest(e, test.test_id, test.test_name)}>
                          <HiTrash />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
};

export default TestSelection;
