import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { gradingAPI } from '../services/api';
import Toast from '../components/Toast';
import ImagePreview from '../components/ImagePreview';
import useFileUpload from '../hooks/useFileUpload';
import {
  HiArrowLeft, HiUpload, HiDocumentText, HiX, HiCheckCircle,
  HiInformationCircle, HiCloudUpload, HiBookOpen, HiAcademicCap,
  HiCalendar, HiClipboardList, HiCollection,
  HiExclamationCircle
} from 'react-icons/hi';
import './UploadAnswers.css';

const UploadAnswers = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tests, setTests] = useState([]);
  const [students, setStudents] = useState([]);
  const [selectedTest, setSelectedTest] = useState('');
  const [toast, setToast] = useState(null);

  // Upload mode: 'individual' or 'bulk'
  const [uploadMode, setUploadMode] = useState('individual');

  // Bulk upload state
  const [classPdfFiles, setClassPdfFiles] = useState([]);
  const [bulkDragActive, setBulkDragActive] = useState(false);
  const [bulkStep, setBulkStep] = useState('upload'); // 'upload' | 'review' | 'done'
  const [scanData, setScanData] = useState(null); // from scan_class_pdf response
  const [scanStudents, setScanStudents] = useState([]); // editable student list
  const [bulkResults, setBulkResults] = useState(null);
  const [previewImage, setPreviewImage] = useState(null);

  // ERP Mapping state
  const [erpFile, setErpFile] = useState(null);

  const getSelectedTestDetails = () => {
    return tests.find(t => t.test_id === selectedTest);
  };

  const testDetails = getSelectedTestDetails();

  const handleToast = useCallback((t) => setToast(t), []);

  const {
    uploadedFiles,
    dragActive,
    handleFileSelect,
    handleDrag,
    handleDrop,
    handleRemoveFile,
    clearFiles,
  } = useFileUpload({
    students,
    grade: testDetails?.grade || '',
    onToast: handleToast,
  });

  useEffect(() => {
    loadData();

    const testId = searchParams.get('testId');
    if (testId) {
      setSelectedTest(testId);
    }
  }, [searchParams]);


  const loadData = async () => {
    try {
      const [testsData, studentsData] = await Promise.all([
        gradingAPI.getTests(),
        gradingAPI.getStudents(),
      ]);
      setTests(testsData.results || testsData);
      setStudents(studentsData.results || studentsData);
    } catch (err) {
      console.error('Failed to load data:', err);
      setError('Failed to load tests and students');
    }
  };

  const handleTestChange = async (e) => {
    setSelectedTest(e.target.value);
    clearFiles();
    setClassPdfFiles([]);
    setErpFile(null);
    setBulkStep('upload');
    setScanData(null);
    setScanStudents([]);
    setBulkResults(null);
    setError('');
  };

  const handleModeChange = (mode) => {
    setUploadMode(mode);
    setError('');
    setBulkStep('upload');
    setScanData(null);
    setScanStudents([]);
    setBulkResults(null);
  };

  // Individual upload handler (existing)
  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!selectedTest) {
      setError('Please select a test');
      return;
    }

    if (uploadedFiles.length === 0) {
      setError('Please upload at least one answer sheet');
      return;
    }

    setLoading(true);

    try {
      let successCount = 0;
      let failedCount = 0;

      for (let { file, student, rollNumber } of uploadedFiles) {
        try {
          const formData = new FormData();
          formData.append('test_id', selectedTest);

          if (!student.isNew && student.student_id) {
            formData.append('student_id', student.student_id);
          }

          formData.append('roll_number', rollNumber);
          formData.append('answer_sheet', file);

          await gradingAPI.uploadAnswers(formData);
          successCount++;
        } catch (err) {
          console.error(`Failed to upload for ${rollNumber}:`, err);
          failedCount++;
        }
      }

      if (successCount > 0) {
        setToast({
          message: `Successfully uploaded ${successCount} answer sheet(s)!${failedCount > 0 ? ` (${failedCount} failed)` : ''}`,
          type: successCount === uploadedFiles.length ? 'success' : 'info'
        });
      }

      if (successCount === uploadedFiles.length) {
        setSelectedTest('');
        clearFiles();
      }
    } catch (err) {
      console.error('Failed to upload answers:', err);
      setToast({
        message: err.response?.data?.message || 'Failed to upload answer sheets. Please try again.',
        type: 'error'
      });
    } finally {
      setLoading(false);
    }
  };

  // Bulk upload handlers
  const handleBulkDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setBulkDragActive(true);
    } else if (e.type === 'dragleave') {
      setBulkDragActive(false);
    }
  };

  const handleBulkDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setBulkDragActive(false);

    const files = Array.from(e.dataTransfer.files);
    const pdfFiles = files.filter(f => f.type === 'application/pdf' || f.name.endsWith('.pdf'));
    const nonPdf = files.length - pdfFiles.length;
    if (nonPdf > 0) {
      setToast({ message: `${nonPdf} non-PDF file(s) skipped. Only PDFs are accepted.`, type: 'error' });
    }
    if (pdfFiles.length > 0) {
      setClassPdfFiles(prev => [...prev, ...pdfFiles]);
      setBulkResults(null);
    }
  };

  const handleBulkFileSelect = (e) => {
    const files = Array.from(e.target.files);
    const pdfFiles = files.filter(f => f.type === 'application/pdf' || f.name.endsWith('.pdf'));
    const nonPdf = files.length - pdfFiles.length;
    if (nonPdf > 0) {
      setToast({ message: `${nonPdf} non-PDF file(s) skipped. Only PDFs are accepted.`, type: 'error' });
    }
    if (pdfFiles.length > 0) {
      setClassPdfFiles(prev => [...prev, ...pdfFiles]);
      setBulkResults(null);
    }
    e.target.value = '';
  };

  const handleRemoveBulkFile = (index) => {
    setClassPdfFiles(prev => prev.filter((_, i) => i !== index));
  };

  // Step 1: Scan the PDF to detect students
  const handleBulkScan = async () => {
    setError('');

    if (!selectedTest) {
      setError('Please select a test');
      return;
    }
    if (classPdfFiles.length === 0) {
      setError('Please upload at least one class PDF');
      return;
    }

    setLoading(true);

    try {
      const formData = new FormData();
      formData.append('test_id', selectedTest);
      classPdfFiles.forEach(f => formData.append('class_pdf', f));
      if (erpFile) {
        formData.append('erp_excel', erpFile);
      }

      const result = await gradingAPI.scanClassPdf(formData);
      setScanData(result);
      setScanStudents(result.students.map(s => ({ ...s })));
      setBulkStep('review');

      setToast({
        message: `Detected ${result.num_students} students in ${result.total_pages} pages`,
        type: 'success'
      });
    } catch (err) {
      console.error('Scan failed:', err);
      const errorMsg = err.response?.data?.error || 'Failed to scan class PDF';
      setError(errorMsg);
      setToast({ message: errorMsg, type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  // Step 2: Process with confirmed roll numbers
  const handleBulkProcess = async () => {
    setError('');

    // Validate all students have roll numbers
    const missing = scanStudents.filter(s => !s.roll_number.trim());
    if (missing.length > 0) {
      setError(`Please enter roll numbers for all ${missing.length} students without one.`);
      return;
    }

    setLoading(true);
    setBulkResults(null);

    try {
      const result = await gradingAPI.processClassPdf({
        test_id: selectedTest,
        scan_id: scanData.scan_id,
        students: JSON.stringify(scanStudents),
      });

      setBulkResults(result);
      setBulkStep('done');

      setToast({
        message: `${result.success}/${result.total} students processed successfully`,
        type: result.failed > 0 ? 'info' : 'success'
      });
    } catch (err) {
      console.error('Process failed:', err);
      const errorMsg = err.response?.data?.error || 'Failed to process class PDF';
      setError(errorMsg);
      setToast({ message: errorMsg, type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const handleStudentRollChange = (index, value) => {
    setScanStudents(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], roll_number: value };
      return updated;
    });
  };

  const matchedStudents = students.filter(s => s.grade === testDetails?.grade);

  return (
    <>
      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}

      <div className="ua-page">
        {/* Top bar */}
        <div className="ua-topbar">
          <button className="ua-back" onClick={() => navigate('/', { state: location.state })}>
            <HiArrowLeft />
            <span>Back to Tests</span>
          </button>

          <div className="ua-topbar-title">
            <h1>Upload Answer Sheets</h1>
            <p>Submit student answer sheets for anonymous grading</p>
          </div>

          <div className="ua-topbar-actions">
            {uploadMode === 'individual' && uploadedFiles.length > 0 && (
              <>
                <button className="ua-btn-outline" onClick={() => navigate('/', { state: location.state })}>
                  Cancel
                </button>
                <button
                  className="ua-btn-primary"
                  onClick={handleSubmit}
                  disabled={loading || !selectedTest}
                >
                  <HiUpload />
                  {loading ? 'Uploading...' : `Upload (${uploadedFiles.length})`}
                </button>
              </>
            )}
            {uploadMode === 'bulk' && bulkStep === 'upload' && classPdfFiles.length > 0 && (
              <>
                <button className="ua-btn-outline" onClick={() => { setClassPdfFiles([]); }}>
                  Cancel
                </button>
                <button
                  className="ua-btn-primary"
                  onClick={handleBulkScan}
                  disabled={loading || !selectedTest}
                >
                  <HiUpload />
                  {loading ? 'Scanning...' : 'Scan PDF'}
                </button>
              </>
            )}
            {uploadMode === 'bulk' && bulkStep === 'review' && (
              <>
                <button className="ua-btn-outline" onClick={() => { setBulkStep('upload'); setScanData(null); setScanStudents([]); }}>
                  Back
                </button>
                <button
                  className="ua-btn-primary"
                  onClick={handleBulkProcess}
                  disabled={loading}
                >
                  <HiUpload />
                  {loading ? 'Processing...' : `Process ${scanStudents.length} Students`}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="ua-content">
          {error && (
            <div className="ua-error">
              <HiInformationCircle />
              <span>{error}</span>
            </div>
          )}

          <div className="ua-content-grid">
            {/* Left column: Form */}
            <div className="ua-form-col">
              {/* Test Selector */}
              <div className="ua-card">
                <div className="ua-card-header">
                  <HiClipboardList className="ua-card-icon" />
                  <h2>Select Test</h2>
                </div>
                <div className="ua-field">
                  <label>Choose a test to upload answer sheets for</label>
                  <select
                    value={selectedTest}
                    onChange={handleTestChange}
                    required
                  >
                    <option value="">-- Select a test --</option>
                    {tests.map(test => (
                      <option key={test.test_id} value={test.test_id}>
                        {test.test_name} ({test.grade}) - {test.test_date}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {testDetails && (
                <>
                  {/* Upload Mode Toggle */}
                  <div className="ua-mode-toggle">
                    <button
                      className={`ua-mode-btn ${uploadMode === 'individual' ? 'active' : ''}`}
                      onClick={() => handleModeChange('individual')}
                    >
                      <HiDocumentText />
                      Individual PDFs
                    </button>
                    <button
                      className={`ua-mode-btn ${uploadMode === 'bulk' ? 'active' : ''}`}
                      onClick={() => handleModeChange('bulk')}
                    >
                      <HiCollection />
                      Class PDF (Bulk)
                    </button>
                  </div>

                  {uploadMode === 'individual' ? (
                    <>
                      {/* Students panel */}
                      {matchedStudents.length > 0 && (
                        <div className="ua-students-panel">
                          <details>
                            <summary>
                              <HiDocumentText />
                              <span>Available Students ({matchedStudents.length})</span>
                            </summary>
                            <div className="ua-students-list">
                              {matchedStudents.map(student => (
                                <span key={student.student_id} className="ua-student-chip">
                                  <strong>{student.roll_number}</strong>
                                  {student.name}
                                </span>
                              ))}
                            </div>
                          </details>
                        </div>
                      )}

                      {/* Upload Zone */}
                      <div
                        className={`ua-upload-zone ${dragActive ? 'drag-active' : ''}`}
                        onDragEnter={handleDrag}
                        onDragLeave={handleDrag}
                        onDragOver={handleDrag}
                        onDrop={handleDrop}
                        onClick={() => document.getElementById('file-input').click()}
                      >
                        <HiCloudUpload className="ua-upload-icon" />
                        <h3>Drop files here or click to browse</h3>
                        <p>PDF, JPG, PNG — Filename must be the student's roll number</p>

                        <input
                          id="file-input"
                          type="file"
                          multiple
                          accept="image/*,application/pdf,.pdf"
                          onChange={handleFileSelect}
                          style={{ display: 'none' }}
                        />

                        <button type="button" className="ua-btn-primary ua-browse-btn" onClick={(e) => {
                          e.stopPropagation();
                          document.getElementById('file-input').click();
                        }}>
                          <HiUpload /> Browse Files
                        </button>
                      </div>

                      {/* Uploaded Files */}
                      {uploadedFiles.length > 0 && (
                        <div className="ua-card">
                          <div className="ua-card-header">
                            <HiDocumentText className="ua-card-icon" />
                            <h2>Uploaded Files</h2>
                            <span className="ua-card-badge">{uploadedFiles.length} files</span>
                          </div>

                          <div className="ua-files-list">
                            {uploadedFiles.map((item, index) => (
                              <div key={index} className={`ua-file-row ${item.student.isNew ? 'new' : ''}`}>
                                <HiDocumentText className="ua-file-icon" />
                                <div className="ua-file-info">
                                  <span className="ua-file-name">{item.file.name}</span>
                                  <span className="ua-file-meta">
                                    Roll: {item.rollNumber} — {item.student.name} ({item.student.grade})
                                    {item.student.isNew && <span className="ua-new-tag"><HiCheckCircle /> New</span>}
                                  </span>
                                </div>
                                <span className="ua-file-size">{(item.file.size / 1024).toFixed(0)}KB</span>
                                <button
                                  type="button"
                                  className="ua-file-remove"
                                  onClick={(e) => { e.stopPropagation(); handleRemoveFile(index); }}
                                  title="Remove"
                                >
                                  <HiX />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {/* ===== BULK UPLOAD MODE ===== */}

                      {/* Step 1: Upload PDF */}
                      {bulkStep === 'upload' && (
                        <>
                          <div
                            className={`ua-upload-zone ${bulkDragActive ? 'drag-active' : ''}`}
                            onDragEnter={handleBulkDrag}
                            onDragLeave={handleBulkDrag}
                            onDragOver={handleBulkDrag}
                            onDrop={handleBulkDrop}
                            onClick={() => document.getElementById('bulk-file-input').click()}
                          >
                            <HiCloudUpload className="ua-upload-icon" />
                            <h3>Drop PDF files here or click to browse</h3>
                            <p>One or more PDFs with students' answer sheets (cover pages required)</p>
                            <button type="button" className="ua-btn-primary ua-browse-btn" onClick={(e) => {
                              e.stopPropagation();
                              document.getElementById('bulk-file-input').click();
                            }}>
                              <HiUpload /> Browse PDFs
                            </button>
                            <input
                              id="bulk-file-input"
                              type="file"
                              accept="application/pdf,.pdf"
                              multiple
                              onChange={handleBulkFileSelect}
                              style={{ display: 'none' }}
                            />
                          </div>

                          {/* Selected PDF files list */}
                          {classPdfFiles.length > 0 && (
                            <div className="ua-card">
                              <div className="ua-card-header">
                                <HiDocumentText className="ua-card-icon" />
                                <h2>Selected PDFs</h2>
                                <span className="ua-card-badge">{classPdfFiles.length} file{classPdfFiles.length !== 1 ? 's' : ''}</span>
                              </div>
                              <div className="ua-files-list">
                                {classPdfFiles.map((file, index) => (
                                  <div key={index} className="ua-file-row">
                                    <HiDocumentText className="ua-file-icon" />
                                    <div className="ua-file-info">
                                      <span className="ua-file-name">{file.name}</span>
                                      <span className="ua-file-meta">
                                        {(file.size / (1024 * 1024)).toFixed(1)} MB
                                      </span>
                                    </div>
                                    <button
                                      className="ua-file-remove"
                                      onClick={() => handleRemoveBulkFile(index)}
                                      title="Remove"
                                    >
                                      <HiX />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* ERP Mapping */}
                          <div className="ua-card">
                            <div className="ua-card-header">
                              <HiAcademicCap className="ua-card-icon" />
                              <h2>ERP Mapping</h2>
                              {erpFile && <span className="ua-card-badge ua-badge-success">Uploaded</span>}
                            </div>
                            <p className="ua-erp-desc">
                              Upload an Excel/CSV with student ERP numbers. The system will fuzzy-match OCR results to the nearest ERP from your list.
                            </p>
                            <div className="ua-erp-upload">
                              {erpFile ? (
                                <div className="ua-erp-file-row">
                                  <HiDocumentText className="ua-file-icon" />
                                  <div className="ua-file-info">
                                    <span className="ua-file-name">{erpFile.name}</span>
                                    <span className="ua-file-meta">{(erpFile.size / 1024).toFixed(0)} KB</span>
                                  </div>
                                  <button className="ua-file-remove" onClick={() => setErpFile(null)} title="Remove">
                                    <HiX />
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="ua-btn-outline ua-erp-browse"
                                  onClick={() => document.getElementById('erp-file-input').click()}
                                >
                                  <HiUpload /> Upload Excel / CSV
                                </button>
                              )}
                              <input
                                id="erp-file-input"
                                type="file"
                                accept=".xlsx,.xls,.csv"
                                onChange={(e) => {
                                  if (e.target.files[0]) setErpFile(e.target.files[0]);
                                  e.target.value = '';
                                }}
                                style={{ display: 'none' }}
                              />
                            </div>
                          </div>

                          <div className="ua-card">
                            <div className="ua-card-header">
                              <HiInformationCircle className="ua-card-icon" />
                              <h2>How It Works</h2>
                            </div>
                            <div className="ua-bulk-how-it-works">
                              <ol>
                                <li>Upload one or more class PDFs — each student must have an <strong>"Answer Sheet"</strong> cover page</li>
                                <li><strong>(Optional)</strong> Upload an Excel with ERP numbers for accurate matching</li>
                                <li>Click <strong>Scan PDF</strong> — the system detects all cover pages automatically</li>
                                <li>Review the detected students, enter roll numbers, and confirm</li>
                                <li>The system splits and processes each student's answer sheet</li>
                              </ol>
                              <p className="ua-bulk-how-note">
                                Different page counts per student are handled automatically.
                              </p>
                            </div>
                          </div>
                        </>
                      )}

                      {/* Step 2: Review detected students */}
                      {bulkStep === 'review' && scanData && (
                        <>
                          <div className="ua-card ua-scan-summary">
                            <div className="ua-card-header">
                              <HiCheckCircle className="ua-card-icon" />
                              <h2>Scan Complete</h2>
                              <span className="ua-card-badge ua-badge-success">
                                {scanData.num_students} students found
                              </span>
                            </div>
                            <p className="ua-scan-summary-text">
                              Detected <strong>{scanData.num_students}</strong> students across <strong>{scanData.total_pages}</strong> pages.
                              Enter roll numbers for each student below, then click Process.
                            </p>
                          </div>

                          <div className="ua-card">
                            <div className="ua-card-header">
                              <HiAcademicCap className="ua-card-icon" />
                              <h2>Student Roll Numbers</h2>
                            </div>
                            <div className="ua-review-list">
                              {scanStudents.map((student, index) => (
                                <div key={index} className="ua-review-row">
                                  <span className="ua-review-index">{index + 1}</span>
                                  <div
                                    className="ua-review-thumb"
                                    onClick={() => setPreviewImage({
                                      url: `http://localhost:8002${student.thumbnail_url}`,
                                      label: `Student ${index + 1} — Cover Page ${student.cover_page}`
                                    })}
                                    title="Click to enlarge"
                                  >
                                    <img
                                      src={`http://localhost:8002${student.thumbnail_url}`}
                                      alt={`Cover page ${student.cover_page}`}
                                    />
                                  </div>
                                  <div className="ua-review-fields">
                                    <input
                                      type="text"
                                      className="ua-review-input"
                                      placeholder="Enter roll / ERP number"
                                      value={student.roll_number}
                                      onChange={(e) => handleStudentRollChange(index, e.target.value)}
                                    />
                                    <span className="ua-review-pages">
                                      Pages {student.pages} ({student.page_count}p)
                                    </span>
                                  </div>
                                  <button
                                    className="ua-review-remove"
                                    onClick={() => setScanStudents(prev => prev.filter((_, i) => i !== index))}
                                    title="Remove this student"
                                  >
                                    <HiX />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        </>
                      )}

                      {/* Step 3: Results */}
                      {bulkStep === 'done' && bulkResults && (
                        <div className="ua-card ua-bulk-results">
                          <div className="ua-card-header">
                            <HiCheckCircle className="ua-card-icon" />
                            <h2>Processing Results</h2>
                            <span className={`ua-card-badge ${bulkResults.failed > 0 ? 'ua-badge-warn' : 'ua-badge-success'}`}>
                              {bulkResults.success}/{bulkResults.total} success
                            </span>
                          </div>

                          <div className="ua-bulk-results-list">
                            {bulkResults.results.map((r, i) => (
                              <div key={i} className={`ua-bulk-result-row ${r.status}`}>
                                {r.status === 'success' ? (
                                  <HiCheckCircle className="ua-result-icon success" />
                                ) : (
                                  <HiExclamationCircle className="ua-result-icon failed" />
                                )}
                                <span className="ua-result-roll">{r.roll_number}</span>
                                <span className="ua-result-name">{r.student_name}</span>
                                {r.page_count && (
                                  <span className="ua-result-pages">{r.page_count} pages</span>
                                )}
                                {r.status === 'success' ? (
                                  <span className="ua-result-status success">Success</span>
                                ) : (
                                  <span className="ua-result-status failed" title={r.error}>
                                    Failed
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </div>

            {/* Right column: Info sidebar */}
            <div className="ua-info-col">
              <div className="ua-info-card ua-sticky">
                {testDetails ? (
                  <>
                    <h3>Test Details</h3>
                    <div className="ua-info-item">
                      <HiClipboardList />
                      <div>
                        <span className="ua-info-label">Test Name</span>
                        <span className="ua-info-value">{testDetails.test_name}</span>
                      </div>
                    </div>
                    {testDetails.subject && (
                      <div className="ua-info-item">
                        <HiBookOpen />
                        <div>
                          <span className="ua-info-label">Subject</span>
                          <span className="ua-info-value">{testDetails.subject}</span>
                        </div>
                      </div>
                    )}
                    <div className="ua-info-item">
                      <HiAcademicCap />
                      <div>
                        <span className="ua-info-label">Grade / Class</span>
                        <span className="ua-info-value">{testDetails.grade}</span>
                      </div>
                    </div>
                    <div className="ua-info-item">
                      <HiCalendar />
                      <div>
                        <span className="ua-info-label">Date</span>
                        <span className="ua-info-value">{testDetails.test_date}</span>
                      </div>
                    </div>

                    <div className="ua-info-divider" />

                    <div className="ua-info-stats">
                      <div className="ua-stat">
                        <span className="ua-stat-num">{testDetails.total_questions}</span>
                        <span className="ua-stat-label">Questions</span>
                      </div>
                      <div className="ua-stat">
                        <span className="ua-stat-num">
                          {uploadMode === 'individual'
                            ? uploadedFiles.length
                            : (scanData ? scanData.num_students : (classPdfFiles.length > 0 ? '?' : 0))}
                        </span>
                        <span className="ua-stat-label">
                          {uploadMode === 'individual' ? 'Files Ready' : 'Students'}
                        </span>
                      </div>
                    </div>

                    <div className="ua-info-divider" />

                    {uploadMode === 'individual' ? (
                      <>
                        {/* Filename format notice */}
                        <div className="ua-notice">
                          <HiInformationCircle className="ua-notice-icon" />
                          <div>
                            <strong>Filename Format</strong>
                            <p>Each filename must equal the Student Roll Number (e.g., 2024001.pdf, STU12345.pdf)</p>
                          </div>
                        </div>

                        {/* File types */}
                        <div className="ua-file-types">
                          <span className="ua-type-badge"><HiDocumentText /> PDF</span>
                          <span className="ua-type-badge"><HiDocumentText /> JPG, PNG</span>
                          <span className="ua-type-badge"><HiDocumentText /> Multi-page</span>
                        </div>
                      </>
                    ) : (
                      <>
                        {/* Bulk upload notice */}
                        <div className="ua-notice ua-notice-bulk">
                          <HiInformationCircle className="ua-notice-icon" />
                          <div>
                            <strong>
                              {bulkStep === 'upload' ? 'Step 1: Upload' : bulkStep === 'review' ? 'Step 2: Review' : 'Complete'}
                            </strong>
                            <p>
                              {bulkStep === 'upload' && 'Upload one or more class PDFs. Cover pages will be detected automatically.'}
                              {bulkStep === 'review' && 'Review detected students and enter roll numbers.'}
                              {bulkStep === 'done' && 'Processing complete. Check results below.'}
                            </p>
                          </div>
                        </div>

                        <div className="ua-bulk-summary">
                          {classPdfFiles.length > 0 && (
                            <>
                              <div className="ua-bulk-summary-row">
                                <span>Files</span>
                                <strong>{classPdfFiles.length} PDF{classPdfFiles.length !== 1 ? 's' : ''}</strong>
                              </div>
                              <div className="ua-bulk-summary-row">
                                <span>Total Size</span>
                                <strong>{(classPdfFiles.reduce((sum, f) => sum + f.size, 0) / (1024 * 1024)).toFixed(1)} MB</strong>
                              </div>
                            </>
                          )}
                          {scanData && (
                            <>
                              <div className="ua-bulk-summary-row">
                                <span>Total pages</span>
                                <strong>{scanData.total_pages}</strong>
                              </div>
                              <div className="ua-bulk-summary-row">
                                <span>Students detected</span>
                                <strong>{scanData.num_students}</strong>
                              </div>
                            </>
                          )}
                          {bulkResults && (
                            <>
                              <div className="ua-bulk-summary-row">
                                <span>Successful</span>
                                <strong className="ua-text-success">{bulkResults.success}</strong>
                              </div>
                              {bulkResults.failed > 0 && (
                                <div className="ua-bulk-summary-row">
                                  <span>Failed</span>
                                  <strong className="ua-text-error">{bulkResults.failed}</strong>
                                </div>
                              )}
                            </>
                          )}
                        </div>

                        <div className="ua-file-types">
                          <span className="ua-type-badge"><HiDocumentText /> PDF only</span>
                          <span className="ua-type-badge"><HiCollection /> Auto-detect students</span>
                        </div>
                      </>
                    )}
                  </>
                ) : (
                  <div className="ua-info-empty">
                    <HiClipboardList className="ua-info-empty-icon" />
                    <h3>No Test Selected</h3>
                    <p>Select a test from the dropdown to see details and start uploading answer sheets.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Cover page preview modal */}
      {previewImage && (
        <ImagePreview
          imageUrl={previewImage.url}
          studentCode={previewImage.label}
          onClose={() => setPreviewImage(null)}
        />
      )}
    </>
  );
};

export default UploadAnswers;
