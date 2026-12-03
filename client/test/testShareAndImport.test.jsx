import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi, describe, test, expect, beforeEach } from 'vitest';
import ShareQuizModal from '../src/components/ShareQuizModal';
import QBankImporter from '../src/components/QBankImporter';
import { quizService } from '../src/services/api';
import { extractTextFromPdf, parseQuestionsFromPdfText } from '../src/utils/pdfQuestionParser';

vi.mock('../src/services/api', () => ({
  quizService: {
    bulkImportQuestions: vi.fn(),
  },
}));

vi.mock('../src/utils/pdfQuestionParser', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    extractTextFromPdf: vi.fn(),
  };
});

describe('Phase 8: Real QR Code & QBank File Import System', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('ShareQuizModal renders real QR canvas and Download button for valid MongoId', () => {
    const validQuiz = {
      _id: '507f1f77bcf86cd799439011',
      title: 'Distributed Systems Midterm',
      duration: 60,
      questionsPerStudent: 10,
      totalMarks: 20,
    };

    render(<ShareQuizModal quiz={validQuiz} onClose={() => {}} />);

    const qrBox = screen.getByTestId('real-qr-code');
    expect(qrBox.querySelector('canvas')).not.toBeNull();
    expect(screen.getByRole('button', { name: /download qr png/i })).toBeInTheDocument();
    expect(screen.getByDisplayValue(/\/attend\/507f1f77bcf86cd799439011$/)).toBeInTheDocument();
  });

  test('ShareQuizModal hides QR canvas and warns for unsynced/invalid quiz ID', () => {
    const offlineQuiz = {
      _id: 'mock-quiz-101',
      title: 'Offline Draft Quiz',
      duration: 30,
      questionsPerStudent: 5,
      totalMarks: 10,
    };

    render(<ShareQuizModal quiz={offlineQuiz} onClose={() => {}} />);

    expect(screen.queryByTestId('real-qr-code')).toBeNull();
    expect(screen.getByText(/QR Code Unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/Offline \/ Unsynced Quiz:/i)).toBeInTheDocument();
  });

  test('QBankImporter reads uploaded .csv file and submits raw { csv } payload', async () => {
    quizService.bulkImportQuestions.mockResolvedValueOnce({
      success: true,
      insertedCount: 1,
      errorCount: 0,
      errors: [],
    });
    const onSuccess = vi.fn();

    render(<QBankImporter quizId="507f1f77bcf86cd799439011" onSuccess={onSuccess} />);

    const csvText = 'QuestionText,QuestionType,OptionA,OptionB,CorrectOptionId,Marks\n"2+2?",multiple-choice,3,4,opt_2,1';
    const file = new File([csvText], 'questions.csv', { type: 'text/csv' });
    // jsdom File.text() polyfill safety
    file.text = async () => csvText;

    const input = screen.getByTestId('qbank-file-input');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText(/Loaded file: questions\.csv/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /import question batch/i }));

    await waitFor(() => {
      expect(quizService.bulkImportQuestions).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        { csv: csvText }
      );
      expect(onSuccess).toHaveBeenCalled();
    });
  });

  test('QBankImporter reads uploaded .json file and displays backend row errors', async () => {
    quizService.bulkImportQuestions.mockRejectedValueOnce({
      response: {
        data: {
          message: 'No valid questions found in import payload',
          errors: [{ row: 1, field: 'questionText', message: 'Question text is required' }],
        },
      },
    });

    render(<QBankImporter quizId="507f1f77bcf86cd799439011" />);

    const jsonText = JSON.stringify([{ questionText: '', questionType: 'true-false', correctOptionId: 'opt_1', marks: 1 }]);
    const file = new File([jsonText], 'bank.json', { type: 'application/json' });
    file.text = async () => jsonText;

    const input = screen.getByTestId('qbank-file-input');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText(/Loaded file: bank\.json/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /import question batch/i }));

    await waitFor(() => {
      expect(screen.getByText(/No valid questions found in import payload/i)).toBeInTheDocument();
      expect(screen.getByText(/Row 1 \(questionText\): Question text is required/i)).toBeInTheDocument();
    });
  });

  test('parseQuestionsFromPdfText extracts MCQ and True/False questions accurately', () => {
    const samplePdfText = `
1. Which consensus algorithm uses term numbers? [2 marks]
A) Paxos
B) Raft
C) Zab
D) Gossip
Answer: B

2. Byzantine nodes can forge digital signatures at will.
Answer: False
Marks: 1.5
`;

    const { questions, warnings } = parseQuestionsFromPdfText(samplePdfText);
    expect(warnings).toHaveLength(0);
    expect(questions).toHaveLength(2);
    expect(questions[0]).toEqual({
      questionText: 'Which consensus algorithm uses term numbers?',
      questionType: 'multiple-choice',
      options: [
        { optionId: 'opt_1', text: 'Paxos' },
        { optionId: 'opt_2', text: 'Raft' },
        { optionId: 'opt_3', text: 'Zab' },
        { optionId: 'opt_4', text: 'Gossip' },
      ],
      correctOptionId: 'opt_2',
      marks: 2,
    });
    expect(questions[1]).toEqual({
      questionText: 'Byzantine nodes can forge digital signatures at will.',
      questionType: 'true-false',
      options: [
        { optionId: 'opt_1', text: 'True' },
        { optionId: 'opt_2', text: 'False' },
      ],
      correctOptionId: 'opt_2',
      marks: 1.5,
    });
  });

  test('QBankImporter extracts uploaded .pdf file and submits parsed { questions } payload', async () => {
    extractTextFromPdf.mockResolvedValueOnce(
      '1. What is 2+2?\nA) 3\nB) 4\nAnswer: B\nMarks: 2'
    );
    quizService.bulkImportQuestions.mockResolvedValueOnce({
      success: true,
      insertedCount: 1,
      errorCount: 0,
      errors: [],
    });

    render(<QBankImporter quizId="507f1f77bcf86cd799439011" />);

    const pdfBytes = new Uint8Array([37, 80, 68, 70]); // %PDF
    const file = new File([pdfBytes], 'midterm.pdf', { type: 'application/pdf' });
    file.arrayBuffer = async () => pdfBytes.buffer;

    const input = screen.getByTestId('qbank-file-input');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText(/Extracted 1 question\(s\) from midterm\.pdf/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /import question batch/i }));

    await waitFor(() => {
      expect(quizService.bulkImportQuestions).toHaveBeenCalledWith(
        '507f1f77bcf86cd799439011',
        {
          questions: [
            {
              questionText: 'What is 2+2?',
              questionType: 'multiple-choice',
              options: [
                { optionId: 'opt_1', text: '3' },
                { optionId: 'opt_2', text: '4' },
              ],
              correctOptionId: 'opt_2',
              marks: 2,
            },
          ],
        }
      );
    });
  });
});
