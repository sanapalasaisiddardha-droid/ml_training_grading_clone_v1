import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { gradingAPI } from '../services/api';
import Toast from '../components/Toast';
import useFileUpload from '../hooks/useFileUpload';
import {
  HiArrowLeft, HiUpload, HiDocumentText, HiX, HiCheckCircle,
  HiInformationCircle, HiCloudUpload, HiClipboardCheck,
  HiAcademicCap, HiCollection, HiExclamationCircle
} from 'react-icons/hi';
import ImagePreview from '../components/ImagePreview';
import './CreateTest.css';

const CreateTest = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState(1);
  const [createdTest, setCreatedTest] = useState(null);
  const [students, setStudents] = useState([]);
  const [uploadLoading, setUploadLoading] = useState(false);
  const [toast, setToast] = useState(null);

  // Upload mode: 'individual' or 'bulk'
  const [uploadMode, setUploadMode] = useState('individual');

  // Bulk upload state
  const [classPdfFiles, setClassPdfFiles] = useState([]);
  const [bulkDragActive, setBulkDragActive] = useState(false);
  const [bulkStep, setBulkStep] = useState('upload'); // 'upload' | 'review' | 'done'
  const [scanData, setScanData] = useState(null);
  const [scanStudents, setScanStudents] = useState([]);
  const [bulkResults, setBulkResults] = useState(null);
  const [previewImage, setPreviewImage] = useState(null);

  // ERP Mapping state
  const [erpFile, setErpFile] = useState(null);

  // Question paper state
  const [questionPaperFile, setQuestionPaperFile] = useState(null);
  const [qpPreview, setQpPreview] = useState(null); // { preview_id, page_urls, total_height, ... }
  const [qpBoundaries, setQpBoundaries] = useState([]); // fractions 0-1
  const [qpStep, setQpStep] = useState('upload'); // 'upload' | 'mark' | 'done'
  const [qpLoading, setQpLoading] = useState(false);
  const qpContainerRef = React.useRef(null);
  const [draggingBoundary, setDraggingBoundary] = useState(null);

  const handleToast = useCallback((t) => setToast(t), []);

  const {
    uploadedFiles,
    dragActive,
    handleFileSelect,
    handleDrag,
    handleDrop,
    handleRemoveFile,
  } = useFileUpload({
    students,
    grade: createdTest?.grade || '',
    onToast: handleToast,
  });

  const [testData, setTestData] = useState({
    test_name: '',
    subject: '',
    grade: '',
    section: '',
    total_questions: 5,
    test_date: new Date().toISOString().split('T')[0] + 'T' + new Date().toTimeString().slice(0, 5),
    exam_type: '',
    total_marks: '',
    description: '',
  });
  const [questions, setQuestions] = useState([
    { question_number: 1, question_text: '', max_marks: 2, marking_grid: [0, 0.5, 1, 1.5, 2] },
  ]);

  useEffect(() => {
    loadStudents();
  }, []);

  const loadStudents = async () => {
    try {
      const studentsData = await gradingAPI.getStudents();
      setStudents(studentsData.results || studentsData);
    } catch (err) {
      console.error('Failed to load students:', err);
    }
  };

  const handleTestChange = (e) => {
    const { name, value } = e.target;
    setTestData(prev => ({
      ...prev,
      [name]: name === 'total_questions' ? parseInt(value) : value,
    }));

    if (name === 'total_questions') {
      const newCount = parseInt(value);
      const currentCount = questions.length;
      if (newCount > currentCount) {
        const newQuestions = [...questions];
        for (let i = currentCount; i < newCount; i++) {
          newQuestions.push({
            question_number: i + 1,
            question_text: '',
            max_marks: 2,
            marking_grid: [0, 0.5, 1, 1.5, 2],
          });
        }
        setQuestions(newQuestions);
      } else if (newCount < currentCount) {
        setQuestions(questions.slice(0, newCount));
      }
    }
  };

  const handleQuestionChange = (index, field, value) => {
    const newQuestions = [...questions];
    if (field === 'max_marks') {
      const maxMarks = parseFloat(value);
      newQuestions[index][field] = maxMarks;
      newQuestions[index].marking_grid = generateMarkingGrid(maxMarks);
    } else {
      newQuestions[index][field] = value;
    }
    setQuestions(newQuestions);
  };

  const generateMarkingGrid = (maxMarks) => {
    const grid = [];
    const s = maxMarks <= 5 ? 0.5 : 1;
    for (let i = 0; i <= maxMarks; i += s) {
      grid.push(parseFloat(i.toFixed(1)));
    }
    return grid;
  };

  // Question paper: upload and get preview
  const handleQpUpload = async (testId) => {
    if (!questionPaperFile) return;
    setQpLoading(true);
    try {
      const formData = new FormData();
      formData.append('question_paper', questionPaperFile);
      const result = await gradingAPI.uploadQuestionPaper(testId, formData);
      setQpPreview(result);
      setQpBoundaries([]);
      setQpStep('mark');
    } catch (err) {
      console.error('Question paper upload failed:', err);
      setToast({ message: 'Failed to process question paper.', type: 'error' });
    } finally {
      setQpLoading(false);
    }
  };

  // Question paper: click on image to add boundary line
  const handleQpImageClick = (e) => {
    if (!qpContainerRef.current || !qpPreview) return;
    const inner = qpContainerRef.current.firstElementChild;
    if (!inner) return;
    const rect = qpContainerRef.current.getBoundingClientRect();
    const y = e.clientY - rect.top + qpContainerRef.current.scrollTop;
    const totalHeight = inner.offsetHeight;
    const fraction = y / totalHeight;

    const numBoundariesNeeded = questions.length - 1;
    if (qpBoundaries.length >= numBoundariesNeeded) {
      setToast({ message: `You already have ${numBoundariesNeeded} boundary lines (for ${questions.length} questions). Remove one first.`, type: 'info' });
      return;
    }

    setQpBoundaries(prev => [...prev, fraction].sort((a, b) => a - b));
  };

  // Remove a boundary line
  const handleQpRemoveBoundary = (index) => {
    setQpBoundaries(prev => prev.filter((_, i) => i !== index));
  };

  // Drag boundary line
  const handleQpBoundaryMouseDown = (e, index) => {
    e.stopPropagation();
    e.preventDefault();
    setDraggingBoundary(index);
  };

  React.useEffect(() => {
    if (draggingBoundary === null) return;
    const handleMouseMove = (e) => {
      if (!qpContainerRef.current) return;
      const inner = qpContainerRef.current.firstElementChild;
      if (!inner) return;
      const rect = qpContainerRef.current.getBoundingClientRect();
      const y = e.clientY - rect.top + qpContainerRef.current.scrollTop;
      const totalHeight = inner.offsetHeight;
      const fraction = Math.max(0.01, Math.min(0.99, y / totalHeight));
      setQpBoundaries(prev => {
        const updated = [...prev];
        updated[draggingBoundary] = fraction;
        return updated.sort((a, b) => a - b);
      });
    };
    const handleMouseUp = () => setDraggingBoundary(null);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [draggingBoundary]);

  // Save boundaries to backend
  const handleQpSaveBoundaries = async (testId) => {
    const numBoundariesNeeded = questions.length - 1;
    if (qpBoundaries.length !== numBoundariesNeeded) {
      setToast({ message: `Please mark exactly ${numBoundariesNeeded} boundary lines for ${questions.length} questions. You have ${qpBoundaries.length}.`, type: 'error' });
      return false;
    }
    setQpLoading(true);
    try {
      await gradingAPI.saveQuestionBoundaries(testId, qpPreview.preview_id, qpBoundaries);
      setQpStep('done');
      setToast({ message: 'Question boundaries saved! Question images will appear during grading.', type: 'success' });
      return true;
    } catch (err) {
      console.error('Save boundaries failed:', err);
      setToast({ message: 'Failed to save question boundaries.', type: 'error' });
      return false;
    } finally {
      setQpLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    setError('');
    setLoading(true);

    try {
      // If test already created, go to step 3
      if (createdTest) {
        setStep(3);
        setLoading(false);
        return;
      }

      if (!testData.test_name || !testData.grade || !testData.subject) {
        setError('Please fill in all required fields');
        setLoading(false);
        return;
      }

      // Build data for API — combine grade + section
      const apiData = {
        test_name: testData.test_name,
        subject: testData.subject,
        grade: testData.section ? `${testData.grade} - ${testData.section}` : testData.grade,
        total_questions: testData.total_questions,
        test_date: testData.test_date ? testData.test_date.split('T')[0] : new Date().toISOString().split('T')[0],
        exam_type: testData.exam_type,
      };

      const createdTestData = await gradingAPI.createTest(apiData);
      for (const question of questions) {
        await gradingAPI.createQuestion({
          test: createdTestData.test_id,
          ...question,
        });
      }

      setCreatedTest(createdTestData);
      setToast({ message: 'Test created successfully!', type: 'success' });
      setStep(3);
    } catch (err) {
      console.error('Failed to create test:', err);
      setError(err.response?.data?.message || 'Failed to create test. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleUploadAnswers = async () => {
    if (uploadedFiles.length === 0) {
      setToast({ message: 'Please upload at least one answer sheet', type: 'error' });
      return;
    }
    setUploadLoading(true);
    try {
      let successCount = 0;
      let failedCount = 0;
      for (let { file, student, rollNumber } of uploadedFiles) {
        try {
          const formData = new FormData();
          formData.append('test_id', createdTest.test_id);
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
          type: 'success'
        });
        setTimeout(() => { navigate('/exam-management'); }, 2000);
      }
    } catch (err) {
      console.error('Failed to upload answers:', err);
      setToast({ message: 'Failed to upload answer sheets. Please try again.', type: 'error' });
    } finally {
      setUploadLoading(false);
    }
  };

  const handleModeChange = (mode) => {
    setUploadMode(mode);
    setBulkStep('upload');
    setScanData(null);
    setScanStudents([]);
    setBulkResults(null);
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

  const handleBulkScan = async () => {
    if (!createdTest) return;
    setUploadLoading(true);
    try {
      const formData = new FormData();
      formData.append('test_id', createdTest.test_id);
      classPdfFiles.forEach(f => formData.append('class_pdf', f));
      if (erpFile) {
        formData.append('erp_excel', erpFile);
      }
      const result = await gradingAPI.scanClassPdf(formData);
      setScanData(result);
      setScanStudents(result.students.map(s => ({ ...s })));
      setBulkStep('review');
      setToast({ message: `Detected ${result.num_students} students in ${result.total_pages} pages`, type: 'success' });
    } catch (err) {
      console.error('Scan failed:', err);
      const errorMsg = err.response?.data?.error || 'Failed to scan class PDF';
      setToast({ message: errorMsg, type: 'error' });
    } finally {
      setUploadLoading(false);
    }
  };

  const handleBulkProcess = async () => {
    const missing = scanStudents.filter(s => !s.roll_number.trim());
    if (missing.length > 0) {
      setToast({ message: `Please enter roll numbers for all ${missing.length} students without one.`, type: 'error' });
      return;
    }
    setUploadLoading(true);
    setBulkResults(null);
    try {
      const result = await gradingAPI.processClassPdf({
        test_id: createdTest.test_id,
        scan_id: scanData.scan_id,
        students: JSON.stringify(scanStudents),
      });
      setBulkResults(result);
      setBulkStep('done');
      setToast({
        message: `${result.success}/${result.total} students processed successfully`,
        type: result.failed > 0 ? 'info' : 'success'
      });
      if (result.failed === 0) {
        setTimeout(() => { navigate('/exam-management'); }, 2000);
      }
    } catch (err) {
      console.error('Process failed:', err);
      const errorMsg = err.response?.data?.error || 'Failed to process class PDF';
      setToast({ message: errorMsg, type: 'error' });
    } finally {
      setUploadLoading(false);
    }
  };

  const handleStudentRollChange = (index, value) => {
    setScanStudents(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], roll_number: value };
      return updated;
    });
  };

  const handleSkipUpload = () => {
    navigate('/exam-management', { state: location.state });
  };

  return (
    <>
      {toast && (
        <Toast
          message={toast.message}
          type={toast.type}
          onClose={() => setToast(null)}
        />
      )}

      <div className="ct-page">
        {/* Top bar */}
        <div className="ct-topbar">
          <div className="ct-topbar-left">
            <button className="ct-back" onClick={() => step === 1 ? navigate('/exam-management', { state: location.state }) : setStep(step - 1)}>
              <HiArrowLeft />
              <span>Back</span>
            </button>
          </div>

          <h2 className="ct-page-title">Schedule New Exam</h2>

          <div className="ct-topbar-actions">
            {step > 1 && (
              <button className="ct-btn-outline" onClick={() => setStep(step - 1)}>
                <span>&larr;</span> Previous
              </button>
            )}
            {step === 1 && (
              <button className="ct-btn-primary ct-btn-next" onClick={() => {
                if (!testData.test_name || !testData.exam_type) {
                  setError('Please fill in Exam Name and Exam Type');
                  return;
                }
                setError('');
                setStep(2);
              }}>
                Next <span>&rarr;</span>
              </button>
            )}
            {step === 2 && (
              <button className="ct-btn-primary ct-btn-next" disabled={loading} onClick={handleSubmit}>
                {loading ? 'Creating...' : 'Next'} <span>&rarr;</span>
              </button>
            )}
            {step === 3 && (
              <>
                {uploadMode === 'individual' && uploadedFiles.length > 0 && (
                  <button
                    className="ct-btn-primary"
                    onClick={handleUploadAnswers}
                    disabled={uploadLoading}
                  >
                    <HiUpload />
                    {uploadLoading ? 'Uploading...' : `Upload (${uploadedFiles.length})`}
                  </button>
                )}
                {uploadMode === 'bulk' && bulkStep === 'upload' && classPdfFiles.length > 0 && (
                  <button
                    className="ct-btn-primary"
                    onClick={handleBulkScan}
                    disabled={uploadLoading}
                  >
                    <HiUpload />
                    {uploadLoading ? 'Scanning...' : 'Scan PDF'}
                  </button>
                )}
                {uploadMode === 'bulk' && bulkStep === 'review' && (
                  <button
                    className="ct-btn-primary"
                    onClick={handleBulkProcess}
                    disabled={uploadLoading}
                  >
                    <HiUpload />
                    {uploadLoading ? 'Processing...' : `Process ${scanStudents.length} Students`}
                  </button>
                )}
                {uploadMode === 'bulk' && bulkStep === 'done' && (
                  <button className="ct-btn-primary" onClick={() => setStep(4)}>
                    Next: Answer Key <span>&rarr;</span>
                  </button>
                )}
                <button className="ct-btn-outline" onClick={() => setStep(4)}>Skip to Answer Key</button>
              </>
            )}
            {step === 4 && (
              <>
                <button className="ct-btn-primary" onClick={() => {
                  if (createdTest) {
                    navigate(`/answer-key?testId=${createdTest.test_id}`);
                  }
                }}>
                  <HiUpload /> Upload Answer Key
                </button>
                <button className="ct-btn-outline" onClick={() => navigate('/exam-management')}>
                  Skip & Finish
                </button>
              </>
            )}
          </div>
        </div>

        {/* Stepper — below topbar */}
        <div className="ct-stepper-bar">
          <div className="ct-stepper">
            <div className={`ct-step ${step >= 1 ? 'active' : ''} ${step > 1 ? 'done' : ''}`}>
              <div className="ct-step-dot">{step > 1 ? <HiCheckCircle /> : '1'}</div>
              <span>Basic Info</span>
            </div>
            <div className={`ct-step-line ${step > 1 ? 'done' : ''}`} />
            <div className={`ct-step ${step >= 2 ? 'active' : ''} ${step > 2 ? 'done' : ''}`}>
              <div className="ct-step-dot">{step > 2 ? <HiCheckCircle /> : '2'}</div>
              <span>Grade & Section</span>
            </div>
            <div className={`ct-step-line ${step > 2 ? 'done' : ''}`} />
            <div className={`ct-step ${step >= 3 ? 'active' : ''} ${step > 3 ? 'done' : ''}`}>
              <div className="ct-step-dot">{step > 3 ? <HiCheckCircle /> : '3'}</div>
              <span>Practice Material</span>
            </div>
            <div className={`ct-step-line ${step > 3 ? 'done' : ''}`} />
            <div className={`ct-step ${step >= 4 ? 'active' : ''}`}>
              <div className="ct-step-dot">4</div>
              <span>Answer Key</span>
            </div>
          </div>
        </div>

        {step === 1 ? (
          /* ===== STEP 1: Basic Info ===== */
          <div className="ct-content">
            <div className="ct-form-centered">
              {error && (
                <div className="ct-error">
                  <HiInformationCircle />
                  <span>{error}</span>
                </div>
              )}

              <div className="ct-field-row">
                <div className="ct-field">
                  <label><span className="ct-required">*</span> Exam Name</label>
                  <input
                    type="text"
                    name="test_name"
                    value={testData.test_name}
                    onChange={handleTestChange}
                    placeholder="Enter exam name"
                    required
                  />
                </div>
                <div className="ct-field">
                  <label><span className="ct-required">*</span> Exam Type</label>
                  <select name="exam_type" value={testData.exam_type} onChange={handleTestChange} required>
                    <option value="">Select exam type</option>
                    <option value="Rigour Weekly Test">Rigour Weekly Test</option>
                    <option value="Chapter Test">Chapter Test</option>
                    <option value="Periodic Test">Periodic Test</option>
                    <option value="Endline Assessment">Endline Assessment</option>
                    <option value="Baseline Assessment">Baseline Assessment</option>
                    <option value="Competitive Exam">Competitive Exam</option>
                    <option value="Activity Test">Activity Test</option>
                    <option value="Summative Assessment">Summative Assessment</option>
                    <option value="Unit Test">Unit Test</option>
                    <option value="Weekly Test-MCQs">Weekly Test-MCQs</option>
                    <option value="Normal Test">Normal Test</option>
                  </select>
                </div>
              </div>

              <div className="ct-field-row">
                <div className="ct-field">
                  <label><span className="ct-required">*</span> Exam Date & Time</label>
                  <input
                    type="datetime-local"
                    name="test_date"
                    value={testData.test_date}
                    onChange={handleTestChange}
                    required
                  />
                </div>
                <div className="ct-field">
                  <label><span className="ct-required">*</span> Total Marks</label>
                  <input
                    type="number"
                    name="total_marks"
                    value={testData.total_marks}
                    onChange={handleTestChange}
                    placeholder="Enter total marks"
                    min="1"
                  />
                </div>
              </div>

              <div className="ct-field">
                <label>Description</label>
                <textarea
                  name="description"
                  value={testData.description}
                  onChange={handleTestChange}
                  placeholder="Enter exam description (optional)"
                  rows="3"
                />
              </div>

            </div>
          </div>
        ) : step === 2 ? (
          /* ===== STEP 2: Grade & Section ===== */
          <div className="ct-content">
            <div className="ct-form-centered">
              <div className="ct-field-row">
                <div className="ct-field">
                  <label><span className="ct-required">*</span> Select Grade</label>
                  <select name="grade" value={testData.grade} onChange={handleTestChange} required>
                    <option value="">Select grade</option>
                    <option value="Grade 1">Grade 1</option>
                    <option value="Grade 2">Grade 2</option>
                    <option value="Grade 3">Grade 3</option>
                    <option value="Grade 4">Grade 4</option>
                    <option value="Grade 5">Grade 5</option>
                    <option value="Grade 6">Grade 6</option>
                    <option value="Grade 7">Grade 7</option>
                    <option value="Grade 8">Grade 8</option>
                    <option value="Grade 9">Grade 9</option>
                    <option value="Grade 10">Grade 10</option>
                  </select>
                </div>
                <div className="ct-field">
                  <label><span className="ct-required">*</span> Select Subject</label>
                  <select name="subject" value={testData.subject} onChange={handleTestChange} required>
                    <option value="">Select subject</option>
                    <option value="Mathematics">Mathematics</option>
                    <option value="Science">Science</option>
                    <option value="English">English</option>
                    <option value="Hindi">Hindi</option>
                    <option value="Social Science">Social Science</option>
                    <option value="Computer Science">Computer Science</option>
                    <option value="Physics">Physics</option>
                    <option value="Chemistry">Chemistry</option>
                    <option value="Biology">Biology</option>
                    <option value="Sanskrit">Sanskrit</option>
                    <option value="EVS">EVS</option>
                    <option value="General Knowledge">General Knowledge</option>
                  </select>
                </div>
              </div>

              <div className="ct-field-row">
                <div className="ct-field">
                  <label><span className="ct-required">*</span> Select Sections</label>
                  <select name="section" value={testData.section} onChange={handleTestChange} required>
                    <option value="">Select sections</option>
                    <option value="A">Section A</option>
                    <option value="B">Section B</option>
                    <option value="C">Section C</option>
                  </select>
                </div>
                <div className="ct-field">
                  <label>Total Questions</label>
                  <input
                    type="number"
                    name="total_questions"
                    value={testData.total_questions}
                    onChange={handleTestChange}
                    min="1"
                    max="20"
                  />
                </div>
              </div>

              {/* Questions config */}
              <div className="ct-card">
                <div className="ct-card-header">
                  <HiClipboardCheck className="ct-card-icon" />
                  <h2>Questions</h2>
                  <span className="ct-card-badge">{questions.length} total</span>
                </div>

                <div className="ct-questions">
                  {questions.map((question, index) => (
                    <div key={index} className="ct-question">
                      <div className="ct-question-header">
                        <span className="ct-question-num">Q{question.question_number}</span>
                        <span className="ct-question-marks">{question.max_marks} marks</span>
                      </div>
                      <div className="ct-field-row">
                        <div className="ct-field">
                          <label>Max Marks</label>
                          <input
                            type="number"
                            step="0.5"
                            value={question.max_marks}
                            onChange={(e) => handleQuestionChange(index, 'max_marks', e.target.value)}
                            min="0.5"
                            max="20"
                          />
                        </div>
                        <div className="ct-field ct-field-grow">
                          <label>Marking Grid</label>
                          <div className="ct-marks-grid">
                            {question.marking_grid.map((mark, i) => (
                              <span key={i} className="ct-mark-chip">{mark}</span>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

            </div>
          </div>
        ) : step === 3 ? (
          <div className="ct-content">
            <div className="ct-form-centered">
              {/* Question Paper Upload & Boundary Marking */}
              <div className="ct-card">
                <div className="ct-card-header">
                  <HiDocumentText className="ct-card-icon" />
                  <h2>Question Paper</h2>
                  {qpStep === 'done' && <span className="ct-card-badge ct-badge-success">Boundaries Saved</span>}
                  {qpStep === 'mark' && <span className="ct-card-badge">Mark Boundaries</span>}
                  {qpStep === 'upload' && questionPaperFile && <span className="ct-card-badge ct-badge-success">Selected</span>}
                </div>

                {qpStep === 'upload' && (
                  <>
                    <p className="ct-qp-desc">
                      Upload the question paper (PDF/image). You'll mark where each question starts and ends, and those images will be shown during grading.
                    </p>
                    <div className="ct-qp-upload">
                      {questionPaperFile ? (
                        <div className="ct-qp-file-row">
                          <HiDocumentText className="ct-file-icon" />
                          <div className="ct-file-info">
                            <span className="ct-file-name">{questionPaperFile.name}</span>
                            <span className="ct-file-meta">{(questionPaperFile.size / (1024 * 1024)).toFixed(1)} MB</span>
                          </div>
                          <button className="ct-file-remove" onClick={() => setQuestionPaperFile(null)} title="Remove">
                            <HiX />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="ct-btn-outline ct-qp-browse"
                          onClick={() => document.getElementById('qp-file-input').click()}
                        >
                          <HiUpload /> Upload Question Paper
                        </button>
                      )}
                      <input
                        id="qp-file-input"
                        type="file"
                        accept="application/pdf,.pdf,image/*"
                        onChange={(e) => {
                          if (e.target.files[0]) {
                            setQuestionPaperFile(e.target.files[0]);
                            setQpPreview(null);
                            setQpBoundaries([]);
                            setQpStep('upload');
                          }
                          e.target.value = '';
                        }}
                        style={{ display: 'none' }}
                      />
                      {questionPaperFile && !qpLoading && (
                        <button
                          type="button"
                          className="ct-btn-primary"
                          onClick={() => handleQpUpload(createdTest.test_id)}
                        >
                          Process & Mark Boundaries
                        </button>
                      )}
                      {qpLoading && <span className="ct-qp-loading">Processing question paper...</span>}
                    </div>
                  </>
                )}

                {qpStep === 'mark' && qpPreview && (
                  <>
                    <div className="ct-qp-instructions">
                      <HiInformationCircle />
                      <span>
                        Click on the image to place <strong>{questions.length - 1}</strong> boundary line{questions.length - 1 !== 1 ? 's' : ''} between {questions.length} questions.
                        Drag lines to adjust. Use the X to remove.
                      </span>
                    </div>
                    <div className="ct-qp-boundary-status">
                      {qpBoundaries.length} / {questions.length - 1} boundaries placed
                      {qpBoundaries.length === questions.length - 1 && (
                        <span className="ct-qp-ready"> — Ready to save!</span>
                      )}
                    </div>
                    <div
                      className="ct-qp-scroll"
                      ref={qpContainerRef}
                      onClick={handleQpImageClick}
                    >
                      <div className="ct-qp-inner">
                        {qpPreview.page_urls.map((url, i) => (
                          <img
                            key={i}
                            src={`http://localhost:8002${url}`}
                            alt={`Page ${i + 1}`}
                            className="ct-qp-page-img"
                            draggable={false}
                          />
                        ))}
                        {qpBoundaries.map((fraction, i) => (
                          <div
                            key={i}
                            className="ct-qp-boundary-line"
                            style={{ top: `${fraction * 100}%` }}
                            onMouseDown={(e) => handleQpBoundaryMouseDown(e, i)}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="ct-qp-boundary-label">Q{i + 1} / Q{i + 2}</span>
                            <button
                              className="ct-qp-boundary-remove"
                              onClick={(e) => { e.stopPropagation(); handleQpRemoveBoundary(i); }}
                              title="Remove boundary"
                            >
                              <HiX />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="ct-qp-actions">
                      <button
                        type="button"
                        className="ct-btn-outline"
                        onClick={() => setQpBoundaries([])}
                      >
                        Clear All
                      </button>
                      <button
                        type="button"
                        className="ct-btn-primary"
                        disabled={qpLoading || qpBoundaries.length !== questions.length - 1}
                        onClick={() => handleQpSaveBoundaries(createdTest.test_id)}
                      >
                        {qpLoading ? 'Saving...' : 'Save Boundaries'}
                      </button>
                    </div>
                  </>
                )}

                {qpStep === 'done' && (
                  <div className="ct-qp-done">
                    <HiCheckCircle className="ct-qp-done-icon" />
                    <p>Question boundaries saved! {questions.length} question images will appear during grading.</p>
                  </div>
                )}
              </div>

              {/* Answer Sheets Upload */}
              <div className="ct-card">
                <div className="ct-card-header">
                  <HiCloudUpload className="ct-card-icon" />
                  <h2>Upload Answer Sheets</h2>
                </div>

                {/* Upload Mode Toggle */}
                <div className="ct-mode-toggle ct-mode-toggle-inner">
              <button
                className={`ct-mode-btn ${uploadMode === 'individual' ? 'active' : ''}`}
                onClick={() => handleModeChange('individual')}
              >
                <HiDocumentText />
                Individual PDFs
              </button>
              <button
                className={`ct-mode-btn ${uploadMode === 'bulk' ? 'active' : ''}`}
                onClick={() => handleModeChange('bulk')}
              >
                <HiCollection />
                Class PDF (Bulk)
              </button>
            </div>

            {uploadMode === 'individual' ? (
              <>
                {/* Students panel */}
                {students.length > 0 && (
                  <div className="ct-students-panel">
                    <details>
                      <summary>
                        <HiDocumentText />
                        <span>Available Students ({students.filter(s => s.grade === createdTest?.grade).length})</span>
                      </summary>
                      <div className="ct-students-list">
                        {students
                          .filter(s => s.grade === createdTest?.grade)
                          .map(student => (
                            <span key={student.student_id} className="ct-student-chip">
                              <strong>{student.roll_number}</strong>
                              {student.name}
                            </span>
                          ))}
                        {students.filter(s => s.grade === createdTest?.grade).length === 0 && (
                          <div className="ct-no-students">
                            <HiInformationCircle />
                            <span>No students for grade "{createdTest?.grade}". New students will be auto-created.</span>
                          </div>
                        )}
                      </div>
                    </details>
                  </div>
                )}

                {/* Upload zone */}
                <div
                  className={`ct-upload-zone ${dragActive ? 'drag-active' : ''}`}
                  onDragEnter={handleDrag}
                  onDragLeave={handleDrag}
                  onDragOver={handleDrag}
                  onDrop={handleDrop}
                  onClick={() => document.getElementById('file-input-create').click()}
                >
                  <HiCloudUpload className="ct-upload-icon" />
                  <h3>Drop files here or click to browse</h3>
                  <p>PDF, JPG, PNG — Filename must be the student's roll number</p>
                  <input
                    id="file-input-create"
                    type="file"
                    multiple
                    accept="image/*,application/pdf,.pdf"
                    onChange={handleFileSelect}
                    style={{ display: 'none' }}
                  />
                  <button type="button" className="ct-btn-primary ct-upload-browse" onClick={(e) => {
                    e.stopPropagation();
                    document.getElementById('file-input-create').click();
                  }}>
                    <HiUpload /> Browse Files
                  </button>
                </div>

                {/* Uploaded files */}
                {uploadedFiles.length > 0 && (
                  <div className="ct-files-section">
                    <h3>Uploaded Files ({uploadedFiles.length})</h3>
                    <div className="ct-files-list">
                      {uploadedFiles.map((item, index) => (
                        <div key={index} className={`ct-file-row ${item.student.isNew ? 'new' : ''}`}>
                          <HiDocumentText className="ct-file-icon" />
                          <div className="ct-file-info">
                            <span className="ct-file-name">{item.file.name}</span>
                            <span className="ct-file-meta">
                              Roll: {item.rollNumber} — {item.student.name} ({item.student.grade})
                              {item.student.isNew && <span className="ct-new-tag"><HiCheckCircle /> New</span>}
                            </span>
                          </div>
                          <span className="ct-file-size">{(item.file.size / 1024).toFixed(0)}KB</span>
                          <button className="ct-file-remove" onClick={() => handleRemoveFile(index)} title="Remove">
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
                      className={`ct-upload-zone ${bulkDragActive ? 'drag-active' : ''}`}
                      onDragEnter={handleBulkDrag}
                      onDragLeave={handleBulkDrag}
                      onDragOver={handleBulkDrag}
                      onDrop={handleBulkDrop}
                      onClick={() => document.getElementById('bulk-file-input-create').click()}
                    >
                      <HiCloudUpload className="ct-upload-icon" />
                      <h3>Drop PDF files here or click to browse</h3>
                      <p>One or more PDFs with students' answer sheets (cover pages required)</p>
                      <button type="button" className="ct-btn-primary ct-upload-browse" onClick={(e) => {
                        e.stopPropagation();
                        document.getElementById('bulk-file-input-create').click();
                      }}>
                        <HiUpload /> Browse PDFs
                      </button>
                      <input
                        id="bulk-file-input-create"
                        type="file"
                        accept="application/pdf,.pdf"
                        multiple
                        onChange={handleBulkFileSelect}
                        style={{ display: 'none' }}
                      />
                    </div>

                    {/* Selected PDF files list */}
                    {classPdfFiles.length > 0 && (
                      <div className="ct-card">
                        <div className="ct-card-header">
                          <HiDocumentText className="ct-card-icon" />
                          <h2>Selected PDFs</h2>
                          <span className="ct-card-badge">{classPdfFiles.length} file{classPdfFiles.length !== 1 ? 's' : ''}</span>
                        </div>
                        <div className="ct-files-list">
                          {classPdfFiles.map((file, index) => (
                            <div key={index} className="ct-file-row">
                              <HiDocumentText className="ct-file-icon" />
                              <div className="ct-file-info">
                                <span className="ct-file-name">{file.name}</span>
                                <span className="ct-file-meta">
                                  {(file.size / (1024 * 1024)).toFixed(1)} MB
                                </span>
                              </div>
                              <button
                                className="ct-file-remove"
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
                    <div className="ct-card">
                      <div className="ct-card-header">
                        <HiAcademicCap className="ct-card-icon" />
                        <h2>ERP Mapping</h2>
                        {erpFile && <span className="ct-card-badge ct-badge-success">Uploaded</span>}
                      </div>
                      <p className="ct-erp-desc">
                        Upload an Excel/CSV with student ERP numbers. The system will fuzzy-match OCR results to the nearest ERP from your list.
                      </p>
                      <div className="ct-erp-upload">
                        {erpFile ? (
                          <div className="ct-erp-file-row">
                            <HiDocumentText className="ct-file-icon" />
                            <div className="ct-file-info">
                              <span className="ct-file-name">{erpFile.name}</span>
                              <span className="ct-file-meta">{(erpFile.size / 1024).toFixed(0)} KB</span>
                            </div>
                            <button className="ct-file-remove" onClick={() => setErpFile(null)} title="Remove">
                              <HiX />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="ct-btn-outline ct-erp-browse"
                            onClick={() => document.getElementById('erp-file-input-create').click()}
                          >
                            <HiUpload /> Upload Excel / CSV
                          </button>
                        )}
                        <input
                          id="erp-file-input-create"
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

                    <div className="ct-card">
                      <div className="ct-card-header">
                        <HiInformationCircle className="ct-card-icon" />
                        <h2>How It Works</h2>
                      </div>
                      <div className="ct-bulk-how-it-works">
                        <ol>
                          <li>Upload one or more class PDFs — each student must have an <strong>"Answer Sheet"</strong> cover page</li>
                          <li><strong>(Optional)</strong> Upload an Excel with ERP numbers for accurate matching</li>
                          <li>Click <strong>Scan PDF</strong> — the system detects all cover pages automatically</li>
                          <li>Review the detected students, enter roll numbers, and confirm</li>
                          <li>The system splits and processes each student's answer sheet</li>
                        </ol>
                        <p className="ct-bulk-how-note">
                          Different page counts per student are handled automatically.
                        </p>
                      </div>
                    </div>
                  </>
                )}

                {/* Step 2: Review detected students */}
                {bulkStep === 'review' && scanData && (
                  <>
                    <div className="ct-card ct-scan-summary">
                      <div className="ct-card-header">
                        <HiCheckCircle className="ct-card-icon" />
                        <h2>Scan Complete</h2>
                        <span className="ct-card-badge ct-badge-success">
                          {scanData.num_students} students found
                        </span>
                      </div>
                      <p className="ct-scan-summary-text">
                        Detected <strong>{scanData.num_students}</strong> students across <strong>{scanData.total_pages}</strong> pages.
                        Enter roll numbers for each student below, then click Process.
                      </p>
                    </div>

                    <div className="ct-card">
                      <div className="ct-card-header">
                        <HiAcademicCap className="ct-card-icon" />
                        <h2>Student Roll Numbers</h2>
                      </div>
                      <div className="ct-review-list">
                        {scanStudents.map((student, index) => (
                          <div key={index} className="ct-review-row">
                            <span className="ct-review-index">{index + 1}</span>
                            <div
                              className="ct-review-thumb"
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
                            <div className="ct-review-fields">
                              <input
                                type="text"
                                className="ct-review-input"
                                placeholder="Enter roll / ERP number"
                                value={student.roll_number}
                                onChange={(e) => handleStudentRollChange(index, e.target.value)}
                              />
                              <span className="ct-review-pages">
                                Pages {student.pages} ({student.page_count}p)
                              </span>
                            </div>
                            <button
                              className="ct-review-remove"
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
                  <div className="ct-card ct-bulk-results">
                    <div className="ct-card-header">
                      <HiCheckCircle className="ct-card-icon" />
                      <h2>Processing Results</h2>
                      <span className={`ct-card-badge ${bulkResults.failed > 0 ? 'ct-badge-warn' : 'ct-badge-success'}`}>
                        {bulkResults.success}/{bulkResults.total} success
                      </span>
                    </div>

                    <div className="ct-bulk-results-list">
                      {bulkResults.results.map((r, i) => (
                        <div key={i} className={`ct-bulk-result-row ${r.status}`}>
                          {r.status === 'success' ? (
                            <HiCheckCircle className="ct-result-icon success" />
                          ) : (
                            <HiExclamationCircle className="ct-result-icon failed" />
                          )}
                          <span className="ct-result-roll">{r.roll_number}</span>
                          <span className="ct-result-name">{r.student_name}</span>
                          {r.page_count && (
                            <span className="ct-result-pages">{r.page_count} pages</span>
                          )}
                          {r.status === 'success' ? (
                            <span className="ct-result-status success">Success</span>
                          ) : (
                            <span className="ct-result-status failed" title={r.error}>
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
              </div>

            </div>
          </div>
        ) : step === 4 ? (
          /* ===== STEP 4: Answer Key ===== */
          <div className="ct-content">
            <div className="ct-form-centered">
              <div className="ct-card">
                <div className="ct-card-header">
                  <HiClipboardCheck className="ct-card-icon" />
                  <h2>Answer Key Template</h2>
                </div>

                <div style={{ padding: '24px', textAlign: 'center' }}>
                  <p style={{ color: '#475569', marginBottom: '16px', lineHeight: '1.6' }}>
                    Upload the answer key PDF and mark where each question starts and ends.
                    These boundaries will be used to accurately split student answer sheets into individual questions.
                  </p>
                  <p style={{ color: '#64748b', fontSize: '13px', marginBottom: '24px' }}>
                    The answer key has the <strong>same layout</strong> as student answer sheets.
                    Marking boundaries here means the system won't need to guess where questions are.
                  </p>

                  {createdTest ? (
                    <button
                      className="ct-btn-primary"
                      style={{ padding: '12px 28px', fontSize: '15px' }}
                      onClick={() => navigate(`/answer-key?testId=${createdTest.test_id}`)}
                    >
                      <HiUpload /> Open Answer Key Marker
                    </button>
                  ) : (
                    <p style={{ color: '#dc2626' }}>
                      Please create the test first (Steps 1 & 2) before uploading an answer key.
                    </p>
                  )}

                  <div style={{ marginTop: '24px' }}>
                    <button
                      className="ct-btn-outline"
                      onClick={() => navigate('/exam-management')}
                    >
                      Skip & Go to Exam Management
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}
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

export default CreateTest;
