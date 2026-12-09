pipeline {
  agent any

  environment {
    DOCKERHUB_USER = 'nquocnhu95it'
    DOCKERHUB_BACKEND_REPO = 'booking-backend'
    DOCKERHUB_FRONTEND_REPO = 'booking-frontend'
  }

  options {
    timestamps()
    buildDiscarder(logRotator(numToKeepStr: '20'))
    disableConcurrentBuilds()
    timeout(time: 60, unit: 'MINUTES')
  }

  stages {
    stage('Configure webhook') {
      steps {
        withCredentials([
          string(credentialsId: 'booking-webhook-token', variable: 'WEBHOOK_TOKEN')
        ]) {
          script {
            def token = (env.WEBHOOK_TOKEN ?: '').trim()
            if (token) {
              properties([
                pipelineTriggers([[
                  $class: 'GenericTrigger',
                  genericVariables: [[key: 'ref', value: '$.ref']],
                  token: token,
                  tokenCredentialId: '',
                  causeString: 'Triggered by GitHub push',
                  printContributedVariables: true,
                  printPostContent: false,
                  silentResponse: false,
                  regexpFilterText: '$ref',
                  regexpFilterExpression: 'refs/heads/main'
                ]])
              ])
            } else {
              echo 'booking-webhook-token is empty; webhook trigger not configured.'
            }
          }
        }
      }
    }

    stage('Checkout') {
      steps {
        cleanWs()
        checkout scm
      }
    }

    stage('Test backend') {
      steps {
        sh './booking-infra/scripts/ci/test.sh backend'
      }
    }

    stage('Test frontend') {
      steps {
        sh './booking-infra/scripts/ci/test.sh frontend'
      }
    }

    stage('Build backend image') {
      steps {
        sh './booking-infra/scripts/ci/build.sh backend'
      }
    }

    stage('Build frontend image') {
      steps {
        sh './booking-infra/scripts/ci/build.sh frontend'
      }
    }

    stage('Push images') {
      steps {
        withCredentials([
          string(credentialsId: 'dockerhub-token', variable: 'DOCKERHUB_TOKEN')
        ]) {
          sh './booking-infra/scripts/ci/push.sh backend'
          sh './booking-infra/scripts/ci/push.sh frontend'
        }
      }
    }

    stage('Prepare runtime secrets') {
      steps {
        withCredentials([
          file(credentialsId: 'booking-backend-env', variable: 'BACKEND_ENV_FILE'),
          file(credentialsId: 'booking-google-service-account', variable: 'GOOGLE_SA_FILE')
        ]) {
          sh './booking-infra/scripts/ci/prepare-secrets.sh backend'
        }
      }
    }

    stage('Migrate database') {
      steps {
        sh './booking-infra/scripts/ci/migrate.sh'
      }
    }

    stage('Deploy application') {
      steps {
        sh './booking-infra/scripts/ci/deploy.sh'
      }
    }

    stage('Smoke test') {
      steps {
        sh './booking-infra/scripts/ci/smoke-test.sh all'
      }
    }

    stage('Retain image versions') {
      steps {
        withCredentials([
          string(credentialsId: 'dockerhub-token', variable: 'DOCKERHUB_TOKEN')
        ]) {
          sh './booking-infra/scripts/ci/retention.sh all'
        }
      }
    }
  }

  post {
    always {
      echo "booking-app-ci #${env.BUILD_NUMBER} finished: ${currentBuild.currentResult}"
    }
    failure {
      echo 'Application pipeline failed. The previous containers remain running unless the deploy stage completed.'
    }
  }
}
